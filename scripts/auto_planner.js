/* ============================================================
   AUTO PLANNER — Stardew Valley Crop Planner
   ============================================================
   Módulos:
     CROP_COLORS        — paleta de cores por cultura
     ProfileDP          — gera todos os "perfis" que preenchem
                          exatamente N dias por campo
                          (ex: Bok Choy×4 + Beet×1 = 4+4+4+4+6 = 22 dias...)
     ProfileAllocator   — distribui 247 campos nos perfis de modo
                          que as colheitas totais por cultura sejam iguais
     _buildGrid         — monta grid[campo][dia] para o canvas
     _renderFieldChart  — canvas: colunas=campos, linhas=dias
     AutoPlannerEngine  — orquestra DP + alocação
     AutoPlanner        — controlador de UI
   ============================================================ */

/* ============================================================
   PALETA DE CORES
   ============================================================ */
var CROP_COLORS = [
    '#e53935','#e67e22','#f1c40f','#27ae60',
    '#8e44ad','#3498db','#e91e8c','#00bcd4',
    '#ff7043','#607d8b','#8bc34a','#f06292',
    '#795548','#26c6da','#d4e157','#ff8a65'
];

/* ============================================================
   PROFILE DP
   ============================================================
   Dados os grow_days de cada cultura selecionada e um
   comprimento de temporada (totalDays = seasonEnd - startDay + 1),
   retorna todos os perfis únicos — multisets de culturas que
   somam EXATAMENTE totalDays dias.

   Um "perfil" é representado como um array de inteiros:
     prof[i] = quantas vezes a cultura i aparece naquele campo

   A DP usa somente contagens (multisets) para evitar explosão
   combinatória — a ORDEM dentro do campo é decidida depois.
   ============================================================ */
var ProfileDP = (function () {
    'use strict';

    /**
     * Gera perfis únicos que preenchem exatamente `daysLeft` dias,
     * usando as culturas a partir do índice `startIdx` (para gerar
     * apenas combinações, não permutações).
     *
     * Retorna array de Int32Array (uma por perfil).
     */
    function _gen(daysLeft, startIdx, growDays, n, counters, out) {
        if (daysLeft === 0) {
            out.push(new Int32Array(counters));
            return;
        }
        for (var i = startIdx; i < n; i++) {
            var g = growDays[i];
            if (g <= daysLeft) {
                counters[i]++;
                _gen(daysLeft - g, i, growDays, n, counters, out);
                counters[i]--;
            }
        }
    }

    /**
     * @param {number[]} growDays  — duração de crescimento de cada cultura (dias)
     * @param {number}   totalDays — dias disponíveis no campo (seasonEnd - startDay + 1)
     * @returns {Int32Array[]}     — lista de perfis únicos
     */
    function generate(growDays, totalDays) {
        var n        = growDays.length;
        var counters = new Int32Array(n);
        var out      = [];
        _gen(totalDays, 0, growDays, n, counters, out);
        return out;
    }

    return { generate: generate };
})();


/* ============================================================
   PROFILE ALLOCATOR
   ============================================================
   Dada uma lista de perfis e o número de campos (N),
   encontra quantos campos usam cada perfil tal que as
   colheitas totais por cultura sejam as mais iguais possíveis.

   Algoritmo:
     1. Calcula "vetor de colheitas" de cada perfil (prof[i]).
     2. Loop guloso: a cada iteração, atribui mais 1 campo ao
        perfil que melhor melhora a equidade (minimiza a variância
        das colheitas por cultura).
     3. Repete N vezes.

   Com o perfil-conjunto completo (gerado pelo DP) isso converge
   para soluções próximas do ótimo ILP com custo O(N × nProfiles).
   ============================================================ */
var ProfileAllocator = (function () {
    'use strict';

    function allocate(profiles, nCrops, nFields) {
        var nProfiles = profiles.length;
        var alloc     = new Int32Array(nProfiles);  // quantos campos por perfil
        var harvests  = new Int32Array(nCrops);     // colheitas totais por cultura

        // Pre-calcula soma de colheitas de cada perfil (para rapidez)
        var profSums = profiles.map(function (p) {
            var s = 0;
            for (var i = 0; i < nCrops; i++) s += p[i];
            return s;
        });

        for (var f = 0; f < nFields; f++) {
            // Escolhe o perfil que, ao ser adicionado, minimiza variância
            var bestProf = -1, bestScore = Infinity;

            for (var j = 0; j < nProfiles; j++) {
                var p = profiles[j];
                // Simula adicionar perfil j: calcula variância das colheitas resultantes
                var sum = 0, sumSq = 0;
                for (var i = 0; i < nCrops; i++) {
                    var h = harvests[i] + p[i];
                    sum   += h;
                    sumSq += h * h;
                }
                var mean     = sum / nCrops;
                var variance = sumSq / nCrops - mean * mean;
                // Desempate: prefere o perfil com mais colheitas totais
                var score = variance - profSums[j] * 1e-9;
                if (score < bestScore) {
                    bestScore = score;
                    bestProf  = j;
                }
            }

            alloc[bestProf]++;
            for (var i = 0; i < nCrops; i++) {
                harvests[i] += profiles[bestProf][i];
            }
        }

        return { alloc: alloc, harvests: harvests };
    }

    return { allocate: allocate };
})();


/* ============================================================
   BUILD GRID
   ============================================================
   Dado o plano de alocação (alloc[profIdx] = nCampos),
   constrói grid[campo][dia] = cropIndex (1-based) | 0 (vazio)

   Dentro de cada campo, as culturas do perfil são ordenadas
   pela duração (maior primeiro) para preencher os primeiros
   dias com culturas longas e as curtas nos últimos slots —
   visualmente mais limpo e matematicamente idêntico.
   ============================================================ */
function _buildGrid(profiles, alloc, growDays, cropIds, seasonDays, startDayOffset) {
    // startDayOffset = dias já passados antes de startDay (relativo ao início da temporada)
    var totalFields = 0;
    for (var j = 0; j < alloc.length; j++) totalFields += alloc[j];

    var nCrops = cropIds.length;
    // grid: array de arrays (campo → dias → cropIndex 1-based | 0)
    var grid = [];
    for (var f = 0; f < totalFields; f++) {
        var row = new Uint8Array(seasonDays);
        grid.push(row);
    }

    // Índices de culturas ordenados por grow decrescente (para ordenar sequência)
    var sortedCropIdx = [];
    for (var i = 0; i < nCrops; i++) sortedCropIdx.push(i);
    sortedCropIdx.sort(function (a, b) { return growDays[b] - growDays[a]; });

    var fieldIdx = 0;
    for (var j = 0; j < profiles.length; j++) {
        if (alloc[j] === 0) continue;
        var prof = profiles[j];

        // Monta sequência de plantio: culturas mais longas primeiro
        var seq = [];
        sortedCropIdx.forEach(function (ci) {
            for (var k = 0; k < prof[ci]; k++) seq.push(ci);
        });

        for (var fc = 0; fc < alloc[j]; fc++) {
            var day = startDayOffset;
            for (var s = 0; s < seq.length; s++) {
                var ci  = seq[s];
                var end = day + growDays[ci];
                for (var d = day; d < end && d < seasonDays; d++) {
                    grid[fieldIdx][d] = ci + 1;  // 1-based
                }
                day = end;
            }
            fieldIdx++;
        }
    }

    return { grid: grid, totalFields: totalFields };
}


/* ============================================================
   RENDER FIELD CHART (Canvas)
   ============================================================
   colunas = campos (1..totalFields)
   linhas  = dias da temporada (1..seasonLen)
   cor sólida   = cultura no campo
   #2a1f0e      = campo vazio
   #0d0d0d      = dias anteriores a startDay
   ============================================================ */
function _renderFieldChart(gridData, cropIds, seasonDays, startDayOffset, planData, container) {
    var grid        = gridData.grid;
    var totalFields = gridData.totalFields;

    // Mapa cropIndex(1-based) → cor
    var colorByCropIdx = ['#1a1208'];  // index 0 = vazio
    planData.forEach(function (p, i) {
        colorByCropIdx.push(CROP_COLORS[i % CROP_COLORS.length]);
    });

    var labelW  = 30;
    var availW  = Math.max(240, (container.clientWidth || 600) - labelW);
    var cellW   = Math.max(1, Math.floor(availW / totalFields));
    var cellH   = 14;
    var canvasW = labelW + totalFields * cellW;
    var canvasH = seasonDays * cellH;

    var canvas = document.createElement('canvas');
    canvas.width  = canvasW;
    canvas.height = canvasH;
    canvas.style.cssText = 'width:' + canvasW + 'px;height:' + canvasH + 'px;display:block;image-rendering:pixelated';

    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#1a1208';
    ctx.fillRect(0, 0, canvasW, canvasH);

    for (var r = 0; r < seasonDays; r++) {
        // Rótulos de dia
        if (r === 0 || r === seasonDays - 1 || (r + 1) % 7 === 0) {
            ctx.fillStyle = '#b8860b';
            ctx.font      = '9px monospace';
            ctx.fillText((r + 1).toString(), 2, r * cellH + cellH - 2);
        }

        for (var f = 0; f < totalFields; f++) {
            var ci    = r < startDayOffset ? -1 : grid[f][r];
            var color;
            if (r < startDayOffset) {
                color = '#0d0d0d';
            } else if (!ci) {
                color = '#2a1f0e';
            } else {
                color = colorByCropIdx[ci] || '#888888';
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

    // Separadores entre grupos de perfil
    var acc = 0;
    for (var j = 0; j < planData.length; j++) {
        acc += planData[j].fields;
        if (acc < totalFields) {
            ctx.strokeStyle = 'rgba(255,255,255,0.2)';
            ctx.lineWidth   = 1;
            ctx.beginPath();
            ctx.moveTo(labelW + acc * cellW, 0);
            ctx.lineTo(labelW + acc * cellW, canvasH);
            ctx.stroke();
        }
    }

    // ── Monta container ───────────────────────────────────────────────────────
    container.innerHTML = '';

    var header = document.createElement('div');
    header.className   = 'ap-chart-header';
    header.textContent = '← Dia  |  Campos →';
    container.appendChild(header);
    container.appendChild(canvas);

    // Legenda
    var legend = document.createElement('div');
    legend.className   = 'ap-chart-legend';
    planData.forEach(function (p, i) {
        var item = document.createElement('span');
        item.className = 'ap-legend-item';
        item.innerHTML = '<span class="ap-legend-swatch" style="background:' +
            CROP_COLORS[i % CROP_COLORS.length] + '"></span>' + p.name;
        legend.appendChild(item);
    });
    var emptyItem = document.createElement('span');
    emptyItem.className = 'ap-legend-item';
    emptyItem.innerHTML = '<span class="ap-legend-swatch" style="background:#2a1f0e;border:1px solid #a0845c"></span>Vazio';
    legend.appendChild(emptyItem);
    container.appendChild(legend);

    // Stats de ocupação
    var availCells = totalFields * (seasonDays - startDayOffset);
    var usedCells  = 0;
    for (var ff = 0; ff < totalFields; ff++) {
        for (var dd = startDayOffset; dd < seasonDays; dd++) {
            if (grid[ff][dd]) usedCells++;
        }
    }
    var occ   = availCells > 0 ? Math.round(usedCells / availCells * 100) : 0;
    var waste = availCells - usedCells;

    var stats = document.createElement('div');
    stats.className = 'ap-chart-stats';
    stats.innerHTML =
        'Campos×Dias disponíveis: <b>' + availCells + '</b>&nbsp;&nbsp;' +
        'Utilizados: <b>' + usedCells + '</b> <b class="ap-pos">(' + occ + '%)</b>' +
        (waste > 0
            ? '&nbsp;&nbsp;Vazio: <b class="ap-neg">' + waste + '</b>'
            : '&nbsp;&nbsp;<b class="ap-pos">Aproveitamento total! 🌟</b>');
    container.appendChild(stats);
}


/* ============================================================
   ENGINE PRINCIPAL
   ============================================================ */
var AutoPlannerEngine = (function () {
    'use strict';

    // Ciclos por campo (standalone, sem filler — usado para profit e fallback)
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
        var goalSlider  = params.goalSlider;
        var cropMap     = params.cropData;
        var ids         = params.selectedCrops;

        var seasonStart = params.seasonStart;
        var seasonDays  = seasonEnd - seasonStart + 1;   // normalmente 28
        var fieldDays   = seasonEnd - startDay + 1;       // dias disponíveis para plantar

        var n       = ids.length;
        var growArr = ids.map(function (id) { return cropMap[id].grow; });

        /* ----- SPLIT: regrow vs. non-regrow --------------------------------
           Culturas regrow NÃO entram no DP de perfis (elas ocupam o campo
           inteiro por conta própria e re-colhem automaticamente).
           Entram no DP apenas as culturas non-regrow.
        ------------------------------------------------------------------- */
        var nonRegrowIds = ids.filter(function (id) { return !cropMap[id].regrow; });
        var regrowIds    = ids.filter(function (id) { return  cropMap[id].regrow; });

        /* ----- Calcula ciclos standalone para regrow ---------------------- */
        var cyclesById = {};
        ids.forEach(function (id) {
            cyclesById[id] = Math.max(1, _cycles(startDay, cropMap[id], seasonEnd));
        });

        /* ----- DP de Perfis (somente non-regrow) -------------------------- */
        var profiles    = [];
        var growNR      = nonRegrowIds.map(function (id) { return cropMap[id].grow; });
        var nNR         = nonRegrowIds.length;
        var profHarvests = [];    // harvests[profIdx][cropNRIdx]
        var profFields   = null;  // quantos campos por perfil (resultado da alocação)

        if (nNR > 0 && fieldDays > 0) {
            profiles = ProfileDP.generate(growNR, fieldDays);
        }

        /* ----- Decide quantos campos são regrow vs. non-regrow ------------ */
        // No-waste formula para a proporção (slider=0 → iguais)
        var wEq = (100 - goalSlider) / 100;
        var wPf = goalSlider / 100;

        // Colheitas/campo: regrow via ciclos, non-regrow via perfil médio
        // Para split inicial, trata non-regrow como um grupo uniforme
        var allCyclesEq, allFieldsEq = {};

        if (nonRegrowIds.length === 0) {
            // Só regrow: no-waste clássico
            ids.forEach(function (id) { allFieldsEq[id] = 0; });
            var sumInv = regrowIds.reduce(function (s, id) { return s + 1 / cyclesById[id]; }, 0);
            var T_eq   = sumInv > 0 ? totalFields / sumInv : totalFields / regrowIds.length;
            regrowIds.forEach(function (id) {
                allFieldsEq[id] = Math.max(1, Math.floor(T_eq / cyclesById[id]));
            });
            _scaleToTotal(allFieldsEq, regrowIds, totalFields);
        } else if (regrowIds.length === 0) {
            // Só non-regrow: 100% para DP
            allFieldsEq = null;
        } else {
            // Mix: usa no-waste para split
            var sumInvAll = ids.reduce(function (s, id) { return s + 1 / cyclesById[id]; }, 0);
            var T_eq_all  = sumInvAll > 0 ? totalFields / sumInvAll : totalFields / n;
            ids.forEach(function (id) {
                allFieldsEq[id] = Math.max(1, Math.floor(T_eq_all / cyclesById[id]));
            });
            _scaleToTotal(allFieldsEq, ids, totalFields);
        }

        /* ----- Alocação dos perfis para non-regrow ------------------------ */
        var nrFields = (allFieldsEq === null)
            ? totalFields
            : nonRegrowIds.reduce(function (s, id) { return s + allFieldsEq[id]; }, 0);

        var allocResult = null;
        if (nNR > 0 && profiles.length > 0 && nrFields > 0) {
            allocResult = ProfileAllocator.allocate(profiles, nNR, nrFields);
            profFields  = allocResult.alloc;
        }

        /* ----- Constrói planData ------------------------------------------ */
        var planData    = [];
        var harvestsBy  = {};

        // Regrow entries
        regrowIds.forEach(function (id) {
            var f = allFieldsEq[id] || 0;
            if (f <= 0) return;
            var c = cyclesById[id];
            harvestsBy[id] = f * c;
            planData.push({ id: id, name: cropMap[id].name, crop: cropMap[id],
                            isRegrow: true, fields: f, cycles: c });
        });

        // Non-regrow entries: colheitas = sum(alloc[j] * prof[j][i]) para cada cultura i
        if (allocResult) {
            nonRegrowIds.forEach(function (id, ni) {
                var h = 0;
                for (var j = 0; j < profiles.length; j++) {
                    h += allocResult.alloc[j] * profiles[j][ni];
                }
                harvestsBy[id] = h;
                // Campos: quantos campos têm pelo menos 1 plantio desta cultura
                var f = nrFields;  // todos os campos non-regrow plantam a cultura pelo menos 1x por campo
                // Para exibição na tabela: usa campos totais non-regrow
                // (cada campo plantará esta cultura ao longo da temporada)
                var cycles = h > 0 ? Math.round(h / nrFields * 10) / 10 : 0;
                planData.push({ id: id, name: cropMap[id].name, crop: cropMap[id],
                                isRegrow: false, fields: nrFields, cycles: cycles,
                                harvests: h });
            });
        }

        /* ----- Estatísticas ----------------------------------------------- */
        var hVals = ids.map(function (id) { return harvestsBy[id] || 0; });
        var minH  = Math.min.apply(null, hVals);
        var maxH  = Math.max.apply(null, hVals);

        var totalCost = 0, totalRevenue = 0;
        ids.forEach(function (id) {
            var cd = cropMap[id];
            var h  = harvestsBy[id] || 0;
            // Custo: para non-regrow = 1 semente por plantio = h sementes
            //        para regrow = 1 semente por campo
            var usedF  = allFieldsEq ? (allFieldsEq[id] || 0) : nrFields;
            var scount = cd.regrow ? usedF : h;
            totalCost    += scount * cd.buy;
            totalRevenue += h * cd.sell;
        });

        var totalFieldsUsed = planData.length > 0
            ? (regrowIds.reduce(function (s, id) { return s + (allFieldsEq[id] || 0); }, 0) + nrFields)
            : 0;

        return {
            success:     true,
            planData:    planData,
            profiles:    profiles,
            profAlloc:   profFields,
            growNR:      growNR,
            nonRegrowIds: nonRegrowIds,
            regrowIds:   regrowIds,
            seasonStart: seasonStart,
            startDay:    startDay,
            seasonDays:  seasonDays,
            fieldDays:   fieldDays,
            summary: {
                totalFields:      totalFieldsUsed,
                maxFields:        totalFields,
                harvestsPerCrop:  harvestsBy,
                harvestMin:       minH,
                harvestMax:       maxH,
                harvestDeviation: maxH - minH,
                totalCost:        totalCost,
                totalRevenue:     totalRevenue,
                totalProfit:      totalRevenue - totalCost,
                perCrop: planData.map(function (p) {
                    var cd    = p.crop;
                    var h     = harvestsBy[p.id] || 0;
                    var usedF = allFieldsEq ? (allFieldsEq[p.id] || p.fields) : p.fields;
                    var sc    = cd.regrow ? usedF : h;
                    var cost  = sc * cd.buy;
                    return {
                        id: p.id, name: p.name, crop: cd,
                        isRegrow: p.isRegrow,
                        fields:   p.fields,
                        cycles:   p.cycles,
                        harvests: h,
                        cost:     cost,
                        profit:   h * cd.sell - cost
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
        goalSlider:   0,
        engineResult: null
    };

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

    /* ── Open / Close ──────────────────────────────────────────────────────── */
    function open() {
        var p = window.planner;
        if (!p || !p.cseason) return;

        _state.startDay = p.cdate;
        _state.season   = p.cseason;

        try { $('#crop_planner').modal('hide'); } catch (e) {}

        var relDay = _state.startDay - _state.season.start + 1;
        document.getElementById('ap-season-label').textContent = _state.season.name;
        document.getElementById('ap-day-label').textContent    = relDay;
        document.getElementById('ap-result').style.display     = 'none';
        document.getElementById('ap-input-fields').value       = '';
        document.getElementById('ap-input-budget').value       = '';
        document.getElementById('ap-slider-goal').value        = 0;
        updateSliderLabel(0);

        _renderCropSelector();

        setTimeout(function () {
            document.getElementById('ap-modal-overlay').style.display = 'flex';
        }, 350);
    }

    function close() {
        document.getElementById('ap-modal-overlay').style.display = 'none';
    }

    /* ── Seletor de culturas ─────────────────────────────────────────────── */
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

    /* ── Slider ──────────────────────────────────────────────────────────── */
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

    /* ── Calcular ────────────────────────────────────────────────────────── */
    function calculate() {
        var fieldsInput = document.getElementById('ap-input-fields').value;
        var budgetInput = document.getElementById('ap-input-budget').value;
        var totalFields = fieldsInput ? Math.max(1, parseInt(fieldsInput, 10)) : 247;
        var budget      = budgetInput ? Math.max(1, parseFloat(budgetInput)) : Infinity;

        var checked = [].slice.call(
            document.querySelectorAll('#ap-crop-selector input:checked')
        );
        if (checked.length === 0) { alert('Selecione ao menos uma cultura.'); return; }

        var cropData = {}, selectedIds = [];
        checked.forEach(function (el) {
            var c = window.planner.crops[el.value];
            if (!c || _cycles(_state.startDay, c, _state.season.end) === 0) return;
            cropData[c.id] = c;
            selectedIds.push(c.id);
        });
        if (selectedIds.length === 0) {
            alert('Nenhuma cultura viável para este dia/temporada.'); return;
        }

        // Aviso para dias tardios: DP pode ser lento para fieldDays grandes
        var fieldDays = _state.season.end - _state.startDay + 1;
        if (fieldDays > 28) fieldDays = 28;  // cap de segurança

        var result = AutoPlannerEngine.solve({
            startDay:      _state.startDay,
            seasonEnd:     _state.season.end,
            seasonStart:   _state.season.start,
            totalFields:   totalFields,
            budget:        budget,
            selectedCrops: selectedIds,
            goalSlider:    _state.goalSlider,
            cropData:      cropData
        });

        if (!result.success) { alert(result.error || 'Erro ao calcular plano.'); return; }

        _state.engineResult = result;

        // Monta grid para o gráfico (apenas non-regrow via perfis)
        var gridData = null;
        if (result.profiles && result.profiles.length > 0 && result.profAlloc) {
            var startOffset = result.startDay - result.seasonStart;
            gridData = _buildGrid(
                result.profiles,
                result.profAlloc,
                result.growNR,
                result.nonRegrowIds,
                result.seasonDays,
                startOffset
            );
        }
        _state.gridData = gridData;

        _renderResult(result.summary, totalFields, budget, result);
    }

    /* ── Renderizar resultado ────────────────────────────────────────────── */
    function _renderResult(summary, maxFields, budget, result) {
        var rows = summary.perCrop.map(function (c) {
            var cls  = c.profit >= 0 ? 'ap-pos' : 'ap-neg';
            var sign = c.profit >= 0 ? '+' : '';
            var tag  = c.isRegrow
                ? ' <small style="opacity:.7">(regrow)</small>'
                : '';
            return '<tr>' +
                '<td><img src="' + c.crop.get_image(false) +
                    '" width="20" style="image-rendering:pixelated;vertical-align:middle"/> ' +
                    c.name + tag + '</td>' +
                '<td style="text-align:right">' + c.fields + '</td>' +
                '<td style="text-align:right">' + (typeof c.cycles === 'number' ? (Number.isInteger(c.cycles) ? c.cycles : c.cycles.toFixed(1)) : c.cycles) + 'x</td>' +
                '<td style="text-align:right">' + c.harvests + '</td>' +
                '<td style="text-align:right">' + c.cost.toLocaleString() + 'g</td>' +
                '<td style="text-align:right" class="' + cls + '">' +
                    sign + c.profit.toLocaleString() + 'g</td>' +
                '</tr>';
        }).join('');

        document.getElementById('ap-result-table').innerHTML =
            '<table class="ap-table"><thead><tr>' +
            '<th>Cultura</th><th>Campos</th><th>Ciclos</th>' +
            '<th>Colheitas</th><th>Custo</th><th>Lucro</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table>';

        var tpCls    = summary.totalProfit >= 0 ? 'ap-pos' : 'ap-neg';
        var tpSign   = summary.totalProfit >= 0 ? '+' : '';
        var budgetStr = isFinite(budget) ? budget.toLocaleString() + 'g' : '∞';

        document.getElementById('ap-result-summary').innerHTML =
            '<div class="ap-summary">' +
            '<span>Campos: <b>' + summary.totalFields + ' / ' + maxFields + '</b></span>' +
            '<span>Desvio colheitas: <b>' + summary.harvestDeviation + '</b></span>' +
            '<span>Gasto: <b>' + summary.totalCost.toLocaleString() + 'g / ' + budgetStr + '</b></span>' +
            '<span>Lucro: <b class="' + tpCls + '">' + tpSign +
                summary.totalProfit.toLocaleString() + 'g</b></span>' +
            '</div>';

        document.getElementById('ap-result').style.display = 'block';

        // Renderiza gráfico após visibilidade
        var gd   = _state.gridData;
        var res  = result;
        setTimeout(function () {
            var container = document.getElementById('ap-field-chart');
            if (container && gd) {
                var startOffset = res.startDay - res.seasonStart;
                _renderFieldChart(gd, res.nonRegrowIds, res.seasonDays, startOffset, res.planData, container);
            } else if (container) {
                container.innerHTML = '<p class="ap-no-crops" style="padding:8px">Gráfico disponível para culturas não-regrow.</p>';
            }
        }, 80);
    }

    /* ── Aplicar ao plano ────────────────────────────────────────────────── */
    function applyPlan() {
        var result = _state.engineResult;
        if (!result || !result.planData) return;

        var p        = window.planner;
        var startDay = _state.startDay;

        result.planData.forEach(function (c) {
            // Para non-regrow compartilhados: usa nrFields como fields
            var f = (c.isRegrow ? c.fields : result.profAlloc
                ? result.nonRegrowIds.reduce(function (s, id, ni) {
                    var h = 0;
                    for (var j = 0; j < result.profiles.length; j++) h += result.profAlloc[j] * result.profiles[j][ni];
                    return h;
                  }, 0)
                : c.fields)
                || c.fields;

            // Simplifica: usa c.fields como calculado pelo engine
            var np = {
                crop_id:  c.id,
                amount:   c.fields,
                get_data: function () { return { crop: c.id, amount: c.fields }; }
            };
            p.cyear.add_plan(np, startDay, !c.isRegrow);
        });

        try {
            angular.element(document.querySelector('[ng-controller]')).scope().$apply();
        } catch (e) {}

        close();
    }

    /* ── API pública ─────────────────────────────────────────────────────── */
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
