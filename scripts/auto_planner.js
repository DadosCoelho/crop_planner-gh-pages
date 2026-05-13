/* ============================================================
   AUTO PLANNER — Stardew Valley Crop Planner
   ============================================================
   Módulos:
     CROP_COLORS           — paleta de cores por cultura
     _buildFieldSchedule   — simula ocupação dos campos dia a dia
                             com preenchimento de caudas (filler)
     _renderFieldChart     — canvas: linhas=dias, colunas=campos
     AutoPlannerEngine     — alocação no-waste + blend lucro
     AutoPlanner           — controlador de UI
   ============================================================ */

/* ============================================================
   PALETA DE CORES
   ============================================================ */
var CROP_COLORS = [
    '#e53935', '#e67e22', '#f1c40f', '#27ae60',
    '#8e44ad', '#3498db', '#e91e8c', '#00bcd4',
    '#ff7043', '#607d8b', '#8bc34a', '#f06292',
    '#795548', '#26c6da', '#d4e157', '#ff8a65'
];

/* ============================================================
   CONSTRUTOR DE AGENDA POR CAMPO
   ============================================================
   Retorna grid[fieldIndex][dayRel] = {cropId, isFiller} | null
   dayRel é 0-indexed a partir do início da TEMPORADA (season.start).

   Lógica de preenchimento de cauda (filler):
     Após a última colheita de um campo, os dias restantes são
     preenchidos com a cultura não-regrow mais adequada (que caiba
     nos dias restantes e tenha o menor contador de colheitas
     correntes, para equalizar o estoque final).
   ============================================================ */
function _buildFieldSchedule(planData, startDay, seasonStart, seasonEnd, selectedIds, cropMap) {
    var seasonLen   = seasonEnd - seasonStart + 1;   // normalmente 28
    var relStart    = startDay - seasonStart;         // 0-indexed: dias já passados
    var totalFields = planData.reduce(function (s, p) { return s + p.fields; }, 0);

    // Inicializa grade vazia
    var grid = [];
    for (var f = 0; f < totalFields; f++) {
        grid[f] = [];
        for (var d = 0; d < seasonLen; d++) grid[f][d] = null;
    }

    // Contador de colheitas (para equalizar fillers)
    var harvestCount = {};
    planData.forEach(function (p) { harvestCount[p.id] = p.fields * p.cycles; });
    selectedIds.forEach(function (id) { if (harvestCount[id] === undefined) harvestCount[id] = 0; });

    var tailInfo    = [];
    var fieldOffset = 0;

    planData.forEach(function (p) {
        var crop = p.crop;

        for (var f = 0; f < p.fields; f++) {
            var fi = fieldOffset + f;
            var tailStartRel;                       // 0-indexed relativo ao início da temporada

            if (crop.regrow) {
                // Regrow: planta 1×, colhe no dia grow, depois a cada regrow dias
                var firstH = relStart + crop.grow;
                if (firstH < seasonLen) {
                    var lastH = firstH;
                    var d = firstH + crop.regrow;
                    while (d < seasonLen) { lastH = d; d += crop.regrow; }

                    // Campo ocupado desde o plantio até a última colheita (exclusive)
                    for (var day = relStart; day < lastH; day++) {
                        if (day < seasonLen) grid[fi][day] = { cropId: crop.id, isFiller: false };
                    }
                    tailStartRel = lastH;
                } else {
                    tailStartRel = seasonLen;
                }
            } else {
                // Non-regrow: planta → colhe → replanta imediatamente
                var d = relStart;
                var lastH = relStart;
                while (d + crop.grow <= seasonLen) {
                    var harvest = d + crop.grow;
                    for (var day = d; day < harvest; day++) {
                        if (day < seasonLen) grid[fi][day] = { cropId: crop.id, isFiller: false };
                    }
                    lastH = harvest;
                    d     = harvest;
                }
                tailStartRel = lastH;
            }

            var tailLen = seasonLen - tailStartRel;
            if (tailLen > 0 && tailStartRel < seasonLen) {
                tailInfo.push({ fieldIndex: fi, tailStartRel: tailStartRel, tailLen: tailLen });
            }
        }

        fieldOffset += p.fields;
    });

    // Preenche caudas com melhor filler (menor colheitas correntes)
    // Ordena por cauda mais longa primeiro (maior chance de encaixar culturas)
    tailInfo.sort(function (a, b) { return b.tailLen - a.tailLen; });

    tailInfo.forEach(function (tail) {
        var fi  = tail.fieldIndex;
        var day = tail.tailStartRel;
        var rem = tail.tailLen;

        while (rem > 0) {
            var bestFiller = null, minH = Infinity, bestGrow = 0;

            selectedIds.forEach(function (id) {
                var fc = cropMap[id];
                if (fc && !fc.regrow && fc.grow <= rem) {
                    var h = harvestCount[id] || 0;
                    // Prioridade: menor colheitas → maior grow (aproveita mais dias)
                    if (h < minH || (h === minH && fc.grow > bestGrow)) {
                        bestFiller = fc; minH = h; bestGrow = fc.grow;
                    }
                }
            });
            if (!bestFiller) break;

            var harvestDay = day + bestFiller.grow;
            for (var d = day; d < harvestDay && d < seasonLen; d++) {
                grid[fi][d] = { cropId: bestFiller.id, isFiller: true };
            }
            harvestCount[bestFiller.id]++;
            day = harvestDay;
            rem -= bestFiller.grow;
        }
    });

    return {
        grid:         grid,
        seasonLen:    seasonLen,
        relStart:     relStart,
        totalFields:  totalFields,
        harvestCount: harvestCount      // inclui colheitas primárias + fillers
    };
}

/* ============================================================
   UTILITÁRIO DE COR
   ============================================================ */
function _hexToRgba(hex, alpha) {
    var r = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!r) return hex;
    return 'rgba(' + parseInt(r[1], 16) + ',' + parseInt(r[2], 16) + ',' + parseInt(r[3], 16) + ',' + alpha + ')';
}

/* ============================================================
   RENDERIZADOR DO GRÁFICO DE CAMPOS
   ============================================================
   Canvas onde:
     linhas  = dias da temporada (1 → seasonLen)
     colunas = campos alocados
     cor sólida  = cultura principal
     cor ~55% alpha = filler (plantio encadeado após colheita)
     #2a1f0e     = campo vazio (desperdício)
     #0d0d0d     = dias passados (antes de startDay)
   ============================================================ */
function _renderFieldChart(scheduleData, planData, container) {
    var grid        = scheduleData.grid;
    var seasonLen   = scheduleData.seasonLen;
    var relStart    = scheduleData.relStart;
    var totalFields = scheduleData.totalFields;

    // Mapa de cores: cropId → cor hex
    var colorMap = {};
    planData.forEach(function (p, i) {
        colorMap[p.id] = CROP_COLORS[i % CROP_COLORS.length];
    });

    // Dimensões do canvas
    var labelW   = 28;                                        // margem esquerda (rótulos de dia)
    var availW   = Math.max(200, (container.clientWidth || 580) - labelW);
    var cellW    = Math.max(1, Math.floor(availW / totalFields));
    var cellH    = 12;
    var canvasW  = labelW + totalFields * cellW;
    var canvasH  = seasonLen * cellH;

    var canvas = document.createElement('canvas');
    canvas.width           = canvasW;
    canvas.height          = canvasH;
    canvas.style.width     = canvasW + 'px';
    canvas.style.height    = canvasH + 'px';
    canvas.style.imageRendering = 'pixelated';
    canvas.style.display   = 'block';

    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#1a1208';
    ctx.fillRect(0, 0, canvasW, canvasH);

    for (var r = 0; r < seasonLen; r++) {
        // Rótulos de dia (1, 7, 14, 21, 28)
        if (r === 0 || (r + 1) % 7 === 0 || r === seasonLen - 1) {
            ctx.fillStyle = '#b8860b';
            ctx.font      = '9px monospace';
            ctx.fillText((r + 1).toString(), 1, r * cellH + cellH - 2);
        }

        for (var f = 0; f < totalFields; f++) {
            var cell  = grid[f][r];
            var color;

            if (r < relStart) {
                color = '#0d0d0d';           // dias passados
            } else if (!cell) {
                color = '#2a1f0e';           // campo vazio (desperdício)
            } else {
                var base = colorMap[cell.cropId] || '#888888';
                color = cell.isFiller ? _hexToRgba(base, 0.55) : base;
            }

            ctx.fillStyle = color;
            ctx.fillRect(
                labelW + f * cellW,
                r * cellH,
                cellW > 1 ? cellW - 1 : cellW,
                cellH > 1 ? cellH - 1 : cellH
            );
        }
    }

    // ── Monta o container ──────────────────────────────────────────────────
    container.innerHTML = '';

    var header = document.createElement('div');
    header.className = 'ap-chart-header';
    header.textContent = '← Dia  |  Campos →   (cor sólida = primário · semitransparente = filler)';
    container.appendChild(header);

    container.appendChild(canvas);

    // ── Legenda ────────────────────────────────────────────────────────────
    var legend = document.createElement('div');
    legend.className = 'ap-chart-legend';

    planData.forEach(function (p) {
        var item = document.createElement('span');
        item.className = 'ap-legend-item';
        item.innerHTML =
            '<span class="ap-legend-swatch" style="background:' + colorMap[p.id] + '"></span>' +
            p.name;
        legend.appendChild(item);
    });

    var emptyItem = document.createElement('span');
    emptyItem.className = 'ap-legend-item';
    emptyItem.innerHTML =
        '<span class="ap-legend-swatch" style="background:#2a1f0e;border:1px solid #a0845c"></span>Vazio';
    legend.appendChild(emptyItem);

    container.appendChild(legend);

    // ── Estatísticas de ocupação ───────────────────────────────────────────
    var availCells = totalFields * (seasonLen - relStart);
    var usedCells  = 0;
    for (var ff = 0; ff < totalFields; ff++) {
        for (var rr = relStart; rr < seasonLen; rr++) {
            if (grid[ff][rr]) usedCells++;
        }
    }
    var occ   = availCells > 0 ? Math.round(usedCells / availCells * 100) : 0;
    var waste = availCells - usedCells;

    var stats = document.createElement('div');
    stats.className = 'ap-chart-stats';
    stats.innerHTML =
        'Dias×campos: <b>' + availCells + '</b>&nbsp;&nbsp;' +
        'Utilizados: <b>' + usedCells + '</b> <b class="ap-pos">(' + occ + '%)</b>' +
        (waste > 0
            ? '&nbsp;&nbsp;Vazio: <b class="ap-neg">' + waste + ' dia×campo</b>'
            : '&nbsp;&nbsp;<b class="ap-pos">Aproveitamento total! 🌟</b>');
    container.appendChild(stats);
}


/* ============================================================
   ENGINE
   ============================================================ */
var AutoPlannerEngine = (function () {
    'use strict';

    // ── Ciclos por campo (standalone, sem encadeamento) ───────────────────────
    function _cycles(startDay, crop, seasonEnd) {
        var first = startDay + crop.grow;
        if (first > seasonEnd) return 0;

        if (crop.regrow) {
            var n = 1, d = first + crop.regrow;
            while (d <= seasonEnd) { n++; d += crop.regrow; }
            return n;
        }

        var count = 0, d = startDay;
        while (d + crop.grow <= seasonEnd) { count++; d += crop.grow; }
        return count;
    }

    function solve(params) {
        var startDay    = params.startDay;
        var seasonEnd   = params.seasonEnd;
        var totalFields = params.totalFields;
        var budget      = params.budget;
        var goal        = params.goalSlider;
        var cropMap     = params.cropData;
        var ids         = params.selectedCrops;

        // 1. Ciclos por campo
        var cyc = {};
        ids.forEach(function (id) {
            cyc[id] = Math.max(1, _cycles(startDay, cropMap[id], seasonEnd));
        });

        // 2. Alocação "colheitas iguais" (no-waste formula)
        //    T = totalFields / Σ(1/ciclos_i)  →  campos_i = T / ciclos_i
        var sumInv = ids.reduce(function (s, id) { return s + 1 / cyc[id]; }, 0);
        var T_eq   = sumInv > 0 ? totalFields / sumInv : totalFields / ids.length;

        var eqFields = {};
        ids.forEach(function (id) {
            eqFields[id] = Math.max(1, Math.floor(T_eq / cyc[id]));
        });

        // Distribui campos restantes para o crop com menor total de colheitas
        var usedEq = ids.reduce(function (s, id) { return s + eqFields[id]; }, 0);
        var remEq  = totalFields - usedEq;
        var g = 0;
        while (remEq > 0 && g++ < ids.length * 4) {
            var minId = ids.reduce(function (best, id) {
                return (eqFields[id] * cyc[id]) < (eqFields[best] * cyc[best]) ? id : best;
            }, ids[0]);
            eqFields[minId]++;
            remEq--;
        }

        // 3. Alocação "lucro puro"
        var prf = {};
        ids.forEach(function (id) {
            var cd       = cropMap[id];
            var plantings = cd.regrow ? 1 : cyc[id];
            prf[id] = Math.max(0.001, cd.sell * cyc[id] - cd.buy * plantings);
        });
        var totalPrf = ids.reduce(function (s, id) { return s + prf[id]; }, 0);

        var pfFields = {};
        ids.forEach(function (id) {
            pfFields[id] = Math.max(1, Math.floor((prf[id] / totalPrf) * totalFields));
        });
        _scaleToTotal(pfFields, ids, totalFields);

        // 4. Blend pelo slider
        var wEq = (100 - goal) / 100;
        var wPf = goal / 100;
        var fields = {};
        ids.forEach(function (id) {
            fields[id] = Math.max(1, Math.round(wEq * eqFields[id] + wPf * pfFields[id]));
        });
        _scaleToTotal(fields, ids, totalFields);

        // 5. Restrição de orçamento
        if (isFinite(budget)) {
            var seedCost = {};
            ids.forEach(function (id) {
                var cd = cropMap[id];
                seedCost[id] = cd.buy * (cd.regrow ? 1 : cyc[id]);
            });
            var spent = ids.reduce(function (s, id) { return s + fields[id] * seedCost[id]; }, 0);
            var grd = 0;
            while (spent > budget && grd++ < 20000) {
                var maxId = ids.reduce(function (best, id) {
                    return fields[id] > fields[best] ? id : best;
                }, ids[0]);
                if (fields[maxId] <= 1) break;
                spent -= seedCost[maxId];
                fields[maxId]--;
            }
        }

        // 6. Estatísticas
        var harvestsBy = {}, totalCost = 0, totalRevenue = 0;
        ids.forEach(function (id) {
            var cd        = cropMap[id];
            var f         = fields[id];
            var c         = cyc[id];
            var plantings = cd.regrow ? 1 : c;
            harvestsBy[id] = f * c;
            totalCost     += f * cd.buy * plantings;
            totalRevenue  += f * c * cd.sell;
        });

        var hVals = ids.map(function (id) { return harvestsBy[id]; });
        var minH  = Math.min.apply(null, hVals);
        var maxH  = Math.max.apply(null, hVals);

        var usedFields    = ids.reduce(function (s, id) { return s + fields[id]; }, 0);
        var fieldDaysUsed = ids.reduce(function (s, id) {
            var cd = cropMap[id];
            var c  = cyc[id];
            var d  = cd.regrow ? cd.grow + (c - 1) * cd.regrow : cd.grow * c;
            return s + fields[id] * d;
        }, 0);
        var seasonDays     = seasonEnd - startDay + 1;
        var fieldDaysTotal = totalFields * seasonDays;

        var planData = ids.map(function (id) {
            var cd = cropMap[id];
            return {
                id: id, name: cd.name, crop: cd,
                isRegrow: !!cd.regrow,
                fields:   fields[id],
                cycles:   cyc[id]
            };
        }).filter(function (p) { return p.fields > 0; });

        return {
            success:  true,
            planData: planData,
            summary: {
                totalFields:      usedFields,
                maxFields:        totalFields,
                fieldDaysTotal:   fieldDaysTotal,
                fieldDaysUsed:    fieldDaysUsed,
                occupancyRate:    fieldDaysTotal > 0 ? fieldDaysUsed / fieldDaysTotal : 0,
                harvestsPerCrop:  harvestsBy,
                harvestMin:       minH,
                harvestMax:       maxH,
                harvestDeviation: maxH - minH,
                totalCost:        totalCost,
                totalRevenue:     totalRevenue,
                totalProfit:      totalRevenue - totalCost,
                perCrop: planData.map(function (p) {
                    var cd        = p.crop;
                    var plantings = p.isRegrow ? 1 : p.cycles;
                    var cost      = p.fields * cd.buy * plantings;
                    var revenue   = p.fields * p.cycles * cd.sell;
                    return {
                        id: p.id, name: p.name, crop: cd,
                        isRegrow: p.isRegrow,
                        fields:   p.fields,
                        cycles:   p.cycles,
                        harvests: harvestsBy[p.id],
                        cost:     cost,
                        profit:   revenue - cost
                    };
                })
            }
        };
    }

    function _scaleToTotal(fields, ids, max) {
        var total = ids.reduce(function (s, id) { return s + fields[id]; }, 0);
        if (total <= max) return;
        var ratio = max / total;
        ids.forEach(function (id) {
            fields[id] = Math.max(1, Math.floor(fields[id] * ratio));
        });
    }

    return { solve: solve };
})();


/* ============================================================
   UI CONTROLLER
   ============================================================ */
var AutoPlanner = (function () {
    'use strict';

    var _state = {
        startDay:     1,
        season:       null,
        goalSlider:   50,
        engineResult: null,
        scheduleData: null,
        planData:     null,
        cropData:     null,
        selectedIds:  null
    };

    // ── Cycles helper (filtro de viabilidade no seletor) ──────────────────────
    function _cycles(startDay, crop, seasonEnd) {
        var first = startDay + crop.grow;
        if (first > seasonEnd) return 0;
        if (crop.regrow) {
            var h = 1, d = first + crop.regrow;
            while (d <= seasonEnd) { h++; d += crop.regrow; }
            return h;
        }
        var count = 0, d = startDay;
        while (d + crop.grow <= seasonEnd) { count++; d += crop.grow; }
        return count;
    }

    // ── Open / Close ──────────────────────────────────────────────────────────
    function open() {
        var p = window.planner;
        if (!p || !p.cseason) return;

        _state.startDay = p.cdate;
        _state.season   = p.cseason;

        try { $('#crop_planner').modal('hide'); } catch (e) { /* ignore */ }

        var relDay = _state.startDay - _state.season.start + 1;
        document.getElementById('ap-season-label').textContent = _state.season.name;
        document.getElementById('ap-day-label').textContent    = relDay;
        document.getElementById('ap-result').style.display     = 'none';
        document.getElementById('ap-input-fields').value       = '';
        document.getElementById('ap-input-budget').value       = '';
        document.getElementById('ap-slider-goal').value        = 50;
        updateSliderLabel(50);

        _renderCropSelector();

        setTimeout(function () {
            document.getElementById('ap-modal-overlay').style.display = 'flex';
        }, 350);
    }

    function close() {
        document.getElementById('ap-modal-overlay').style.display = 'none';
    }

    // ── Seletor de culturas ───────────────────────────────────────────────────
    function _renderCropSelector() {
        var p         = window.planner;
        var seasonId  = _state.season.id;
        var startDay  = _state.startDay;
        var seasonEnd = _state.season.end;

        var crops = p.crops_list.filter(function (c) {
            return c.seasons.indexOf(seasonId) !== -1 &&
                   !c.wild &&
                   _cycles(startDay, c, seasonEnd) > 0;
        });

        var grid = document.getElementById('ap-crop-selector');
        if (crops.length === 0) {
            grid.innerHTML = '<p class="ap-no-crops">Nenhuma cultura viável para este dia.</p>';
            return;
        }

        grid.innerHTML = crops.map(function (c) {
            return '<label class="ap-crop-chip">' +
                '<input type="checkbox" value="' + c.id + '" checked />' +
                '<img src="' + c.get_image(false) + '" alt="' + c.name + '" />' +
                '<span>' + c.name + '</span>' +
                '</label>';
        }).join('');
    }

    // ── Slider ────────────────────────────────────────────────────────────────
    function updateSliderLabel(val) {
        _state.goalSlider = parseInt(val, 10);
        var labels = [
            '🌾 Somente colheitas iguais',
            '🌾 Prioridade: colheitas iguais',
            '⚖️ Balanceado',
            '💰 Prioridade: lucro',
            '💰 Somente lucro máximo'
        ];
        var idx = Math.round(val / 25);
        document.getElementById('ap-slider-display').textContent =
            labels[idx] + ' (' + val + '%)';
    }

    function selectAll() {
        [].forEach.call(document.querySelectorAll('#ap-crop-selector input'),
            function (el) { el.checked = true; });
    }

    function deselectAll() {
        [].forEach.call(document.querySelectorAll('#ap-crop-selector input'),
            function (el) { el.checked = false; });
    }

    // ── Calcular ──────────────────────────────────────────────────────────────
    function calculate() {
        var fieldsInput = document.getElementById('ap-input-fields').value;
        var budgetInput = document.getElementById('ap-input-budget').value;
        var totalFields = fieldsInput ? Math.max(1, parseInt(fieldsInput, 10)) : 247;
        var budget      = budgetInput ? Math.max(1, parseFloat(budgetInput)) : Infinity;
        var startDay    = _state.startDay;
        var seasonEnd   = _state.season.end;

        var checked = [].slice.call(
            document.querySelectorAll('#ap-crop-selector input:checked')
        );
        if (checked.length === 0) {
            alert('Selecione ao menos uma cultura.');
            return;
        }

        var cropData = {}, selectedIds = [];
        checked.forEach(function (el) {
            var c = window.planner.crops[el.value];
            if (!c || _cycles(startDay, c, seasonEnd) === 0) return;
            cropData[c.id] = c;
            selectedIds.push(c.id);
        });

        if (selectedIds.length === 0) {
            alert('Nenhuma cultura viável para este dia/temporada.');
            return;
        }

        var result = AutoPlannerEngine.solve({
            startDay:      startDay,
            seasonEnd:     seasonEnd,
            totalFields:   totalFields,
            budget:        budget,
            selectedCrops: selectedIds,
            goalSlider:    _state.goalSlider,
            cropData:      cropData
        });

        if (!result.success) {
            alert(result.error || 'Erro ao calcular plano.');
            return;
        }

        _state.engineResult = result;
        _state.cropData     = cropData;
        _state.selectedIds  = selectedIds;
        _state.planData     = result.planData;

        // Constrói agenda de campos (encadeamento + fillers) para o gráfico
        _state.scheduleData = _buildFieldSchedule(
            result.planData,
            startDay,
            _state.season.start,
            seasonEnd,
            selectedIds,
            cropData
        );

        _renderResult(result.summary, totalFields, budget);
    }

    // ── Renderizar resultado ──────────────────────────────────────────────────
    function _renderResult(summary, maxFields, budget) {
        var rows = summary.perCrop.map(function (c) {
            var cls  = c.profit >= 0 ? 'ap-pos' : 'ap-neg';
            var sign = c.profit >= 0 ? '+' : '';
            var tag  = c.isRegrow ? ' <small style="opacity:.7">(regrow)</small>' : '';
            return '<tr>' +
                '<td><img src="' + c.crop.get_image(false) +
                    '" width="20" style="image-rendering:pixelated;vertical-align:middle"/> ' +
                    c.name + tag + '</td>' +
                '<td style="text-align:right">' + c.fields + '</td>' +
                '<td style="text-align:right">' + c.cycles + 'x</td>' +
                '<td style="text-align:right">' + c.harvests + '</td>' +
                '<td style="text-align:right">' + c.cost.toLocaleString() + 'g</td>' +
                '<td style="text-align:right" class="' + cls + '">' +
                    sign + c.profit.toLocaleString() + 'g</td>' +
                '</tr>';
        }).join('');

        document.getElementById('ap-result-table').innerHTML =
            '<table class="ap-table">' +
            '<thead><tr>' +
            '<th>Cultura</th><th>Campos</th><th>Ciclos</th>' +
            '<th>Colheitas</th><th>Custo</th><th>Lucro</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table>';

        var occupancyPct = Math.round(summary.occupancyRate * 100);
        var tpCls        = summary.totalProfit >= 0 ? 'ap-pos' : 'ap-neg';
        var tpSign       = summary.totalProfit >= 0 ? '+' : '';
        var budgetStr    = isFinite(budget) ? budget.toLocaleString() + 'g' : '∞';

        document.getElementById('ap-result-summary').innerHTML =
            '<div class="ap-summary">' +
            '<span>Campos: <b>' + summary.totalFields + ' / ' + maxFields + '</b></span>' +
            '<span>Ocupação: <b>' + occupancyPct + '%</b></span>' +
            '<span>Desvio colheitas: <b>' + summary.harvestDeviation + '</b></span>' +
            '<span>Gasto: <b>' + summary.totalCost.toLocaleString() + 'g / ' + budgetStr + '</b></span>' +
            '<span>Lucro: <b class="' + tpCls + '">' + tpSign +
                summary.totalProfit.toLocaleString() + 'g</b></span>' +
            '</div>';

        document.getElementById('ap-result').style.display = 'block';

        // Renderiza gráfico após o elemento estar visível
        var pd = _state.planData;
        var sd = _state.scheduleData;
        setTimeout(function () {
            var chartContainer = document.getElementById('ap-field-chart');
            if (chartContainer && sd && pd) {
                _renderFieldChart(sd, pd, chartContainer);
            }
        }, 80);
    }

    // ── Aplicar ao plano ──────────────────────────────────────────────────────
    function applyPlan() {
        var result = _state.engineResult;
        if (!result || !result.planData) return;

        var p        = window.planner;
        var startDay = _state.startDay;

        result.planData.forEach(function (c) {
            if (c.fields <= 0) return;
            var np = {
                crop_id:  c.id,
                amount:   c.fields,
                get_data: function () {
                    return { crop: c.id, amount: c.fields };
                }
            };
            // Regrow: auto_replant=false (re-colhe sozinho)
            // Normal: auto_replant=true  (replanta em cada colheita)
            p.cyear.add_plan(np, startDay, !c.isRegrow);
        });

        try {
            angular.element(
                document.querySelector('[ng-controller]')
            ).scope().$apply();
        } catch (e) { /* digest em andamento */ }

        close();
    }

    // ── API pública ───────────────────────────────────────────────────────────
    return {
        open:              open,
        close:             close,
        calculate:         calculate,
        applyPlan:         applyPlan,
        selectAll:         selectAll,
        deselectAll:       deselectAll,
        updateSliderLabel: updateSliderLabel
    };
})();
