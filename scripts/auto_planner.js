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
        // Verifica se alguma cultura ainda cabe nos dias restantes
        var anyFits = false;
        for (var i = startIdx; i < n; i++) {
            if (growDays[i] <= daysLeft) { anyFits = true; break; }
        }
        // Salva o perfil quando nenhuma cultura cabe mais (dias exatos OU sobra)
        // Garante que ao menos uma cultura foi plantada (evita perfil vazio)
        if (!anyFits) {
            var hasAny = false;
            for (var k = 0; k < n; k++) { if (counters[k] > 0) { hasAny = true; break; } }
            if (hasAny) out.push(new Int32Array(counters));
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
     * @param {number}   totalDays — dias disponíveis no campo (seasonEnd - startDay)
     * @returns {Int32Array[]}     — lista de perfis únicos (preenchem ATÉ totalDays dias)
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

    /**
     * @param profiles   - Int32Array[] gerado pelo ProfileDP
     * @param nCrops     - número de culturas non-regrow
     * @param nFields    - campos a alocar
     * @param goal       - 0 = equalizar colheitas, 100 = maximizar lucro
     * @param sellPrices - Array[nCrops] com preço de venda de cada cultura
     */
    function allocate(profiles, nCrops, nFields, goal, sellPrices) {
        var wEq = (100 - goal) / 100;   // peso equidade (0..1)
        var wPf = goal / 100;           // peso lucro   (0..1)

        // Normaliza preços para que a escala de lucro seja comparável à variância
        var maxSell = 0;
        for (var i = 0; i < nCrops; i++) if (sellPrices[i] > maxSell) maxSell = sellPrices[i];
        var normSell = sellPrices.map(function (s) { return maxSell > 0 ? s / maxSell : 1; });

        var nProfiles = profiles.length;
        var alloc     = new Int32Array(nProfiles);
        var harvests  = new Int32Array(nCrops);

        for (var f = 0; f < nFields; f++) {
            var bestProf = -1, bestScore = Infinity;

            for (var j = 0; j < nProfiles; j++) {
                var p = profiles[j];

                // ── Componente 1: variância das colheitas (minimizar = equidade) ──
                var sum = 0, sumSq = 0;
                for (var i = 0; i < nCrops; i++) {
                    var h = harvests[i] + p[i];
                    sum   += h;
                    sumSq += h * h;
                }
                var mean     = sum / nCrops;
                var variance = sumSq / nCrops - mean * mean;

                // ── Componente 2: receita do perfil (maximizar = lucro) ──────────
                var revenue = 0;
                for (var i = 0; i < nCrops; i++) revenue += p[i] * normSell[i];
                // Inverte para que scores menores = melhor (consistente com min-search)
                var profitScore = nCrops > 0 ? -revenue / nCrops : 0;

                var score = wEq * variance + wPf * profitScore;
                if (score < bestScore) { bestScore = score; bestProf = j; }
            }

            alloc[bestProf]++;
            for (var i = 0; i < nCrops; i++) harvests[i] += profiles[bestProf][i];
        }

        return { alloc: alloc, harvests: harvests };
    }

    return { allocate: allocate };
})();


/* ============================================================
   BUILD FULL GRID
   ============================================================
   Constrói um único grid que contém TODOS os campos:
     - Campos regrow primeiro: cor contínua do dia de plantio
       até o último dia (a cultura fica plantada a temporada toda)
     - Campos non-regrow depois: sequências de culturas encadeadas
       geradas pelos perfis do DP

   grid[campo][dia] = planDataIndex (1-based) | 0 (vazio)
   O índice alinha com CROP_COLORS[i] e planData[i].
   ============================================================ */
function _buildFullGrid(result, seasonDays, startOffset) {
    var planData  = result.planData  || [];
    var profiles  = result.profiles  || [];
    var profAlloc = result.profAlloc || [];
    var growNR    = result.growNR    || [];
    var nrIds     = result.nonRegrowIds || [];
    var nNR       = nrIds.length;

    // Índice de cor: planData[i].id → i+1 (1-based para o grid)
    var cropColorIdx = {};
    planData.forEach(function (p, i) { cropColorIdx[p.id] = i + 1; });

    // Conta campos físicos
    var regrowFieldCount = 0;
    planData.forEach(function (p) { if (p.isRegrow) regrowFieldCount += p.fields; });
    var nrFieldCount = 0;
    for (var j = 0; j < profAlloc.length; j++) nrFieldCount += profAlloc[j];
    var totalFields = regrowFieldCount + nrFieldCount;

    var grid = [];
    for (var f = 0; f < totalFields; f++) grid.push(new Uint8Array(seasonDays));

    var fieldIdx = 0;

    // ── Regrow: campo ocupado do startOffset até o fim da temporada ───────────
    planData.forEach(function (p) {
        if (!p.isRegrow) return;
        var ci = cropColorIdx[p.id];
        for (var f = 0; f < p.fields; f++) {
            for (var d = startOffset; d < seasonDays; d++) grid[fieldIdx][d] = ci;
            fieldIdx++;
        }
    });

    // ── Non-regrow: sequências de perfis encadeados ───────────────────────────
    if (nNR > 0 && profiles.length > 0) {
        var sortedIdx = [];
        for (var i = 0; i < nNR; i++) sortedIdx.push(i);
        sortedIdx.sort(function (a, b) { return growNR[b] - growNR[a]; });

        for (var j = 0; j < profiles.length; j++) {
            if (!profAlloc[j]) continue;
            var prof = profiles[j];
            var seq  = [];
            sortedIdx.forEach(function (ci) {
                for (var k = 0; k < prof[ci]; k++) seq.push(ci);
            });
            for (var fc = 0; fc < profAlloc[j]; fc++) {
                var day = startOffset;
                for (var s = 0; s < seq.length; s++) {
                    var nrIdx = seq[s];
                    var ci    = cropColorIdx[nrIds[nrIdx]];
                    var end   = day + growNR[nrIdx];
                    // Pinta até o dia de colheita inclusive (d <= end).
                    // Para culturas encadeadas, o próximo cultivo sobrescreve a célula compartilhada.
                    for (var d = day; d <= end && d < seasonDays; d++) grid[fieldIdx][d] = ci;
                    day = end;
                }
                fieldIdx++;
            }
        }
    }

    // ── Ordena colunas non-regrow para agrupar visualmente ───────────────────
    // Compara colunas dia a dia (lexicográfico): campos com mesma cultura no
    // mesmo período ficam adjacentes → eliminando o efeito "potato pulando".
    if (nrFieldCount > 1) {
        var nrCols = grid.splice(regrowFieldCount, nrFieldCount);
        nrCols.sort(function (a, b) {
            for (var d = 0; d < seasonDays; d++) {
                if (a[d] !== b[d]) return a[d] - b[d];
            }
            return 0;
        });
        for (var fi = 0; fi < nrCols.length; fi++) grid.push(nrCols[fi]);
    }

    // ── Posições dos separadores verticais ───────────────────────────────────
    // Um separador entre cada cultura regrow e entre o bloco regrow e non-regrow
    var separators = [];
    var acc = 0;
    planData.forEach(function (p) {
        if (!p.isRegrow) return;
        acc += p.fields;
        if (acc < totalFields) separators.push(acc);
    });
    // Separador entre bloco regrow e bloco non-regrow
    if (regrowFieldCount > 0 && nrFieldCount > 0 &&
        separators.indexOf(regrowFieldCount) === -1) {
        separators.push(regrowFieldCount);
    }

    return {
        grid:             grid,
        totalFields:      totalFields,
        regrowFieldCount: regrowFieldCount,
        nrFieldCount:     nrFieldCount,
        separators:       separators
    };
}


/* ============================================================
   RENDER FIELD CHART (Canvas)
   ============================================================
   colunas = campos físicos (regrow primeiro, depois non-regrow)
   linhas  = dias da temporada
   cor sólida  = cultura crescendo no campo
   #2a1f0e     = campo vazio (dia de colheita ou sem plantio)
   #0d0d0d     = dias anteriores a startDay
   ============================================================ */
function _renderFieldChart(gridData, seasonDays, startDayOffset, planData, container) {
    var grid        = gridData.grid;
    var totalFields = gridData.totalFields;

    // Mapa cropIndex(1-based) → cor  (alinha com planData[i] → i+1)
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

    // Separadores verticais entre blocos de culturas
    (gridData.separators || []).forEach(function (sep) {
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth   = 1.5;
        ctx.beginPath();
        ctx.moveTo(labelW + sep * cellW, 0);
        ctx.lineTo(labelW + sep * cellW, canvasH);
        ctx.stroke();
    });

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
        // fieldDays = dias de CRESCIMENTO disponíveis.
        // O último cultivo deve terminar EM seasonEnd, não após:
        //   plantio na posição P, cresce G dias → colhe em P+G
        //   para colher em ≤ seasonEnd: total growing days ≤ seasonEnd - startDay
        var fieldDays   = seasonEnd - startDay;            // NÃO +1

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

        /* ----- Helper: faz split + alocação + planData + stats para N campos -- */
        function _doAlloc(effTotal) {
            var afe = {};

            if (nonRegrowIds.length === 0) {
                // Só regrow
                var sumInvR = regrowIds.reduce(function (s, id) { return s + 1 / cyclesById[id]; }, 0);
                var T_R     = sumInvR > 0 ? effTotal / sumInvR : effTotal / regrowIds.length;
                regrowIds.forEach(function (id) { afe[id] = Math.max(1, Math.floor(T_R / cyclesById[id])); });
                _scaleToTotal(afe, regrowIds, effTotal);
            } else if (regrowIds.length === 0) {
                afe = null;  // 100% para DP
            } else {
                // Mix regrow + non-regrow
                var sumInvM = ids.reduce(function (s, id) { return s + 1 / cyclesById[id]; }, 0);
                var T_M     = sumInvM > 0 ? effTotal / sumInvM : effTotal / n;
                ids.forEach(function (id) { afe[id] = Math.max(1, Math.floor(T_M / cyclesById[id])); });
                _scaleToTotal(afe, ids, effTotal);
            }

            var nrf = (afe === null)
                ? effTotal
                : nonRegrowIds.reduce(function (s, id) { return s + (afe[id] || 0); }, 0);

            var ar = null;
            if (nNR > 0 && profiles.length > 0 && nrf > 0) {
                var nrSell = nonRegrowIds.map(function (id) { return cropMap[id].sell || 0; });
                ar = ProfileAllocator.allocate(profiles, nNR, nrf, goalSlider, nrSell);
            }

            // planData
            var pd = [], hBy = {};
            regrowIds.forEach(function (id) {
                var f = afe ? (afe[id] || 0) : 0;
                if (f <= 0) return;
                var c = cyclesById[id];
                hBy[id] = f * c;
                pd.push({ id: id, name: cropMap[id].name, crop: cropMap[id],
                          isRegrow: true, fields: f, cycles: c });
            });
            if (ar) {
                nonRegrowIds.forEach(function (id, ni) {
                    var h = 0;
                    for (var j = 0; j < profiles.length; j++) h += ar.alloc[j] * profiles[j][ni];
                    hBy[id] = h;
                    pd.push({ id: id, name: cropMap[id].name, crop: cropMap[id],
                              isRegrow: false, fields: h, cycles: 1,
                              harvests: h, profileMode: true });
                });
            }

            // stats
            var tc = 0, tr = 0;
            ids.forEach(function (id) {
                var cd = cropMap[id];
                var h  = hBy[id] || 0;
                var usedF = afe ? (afe[id] || 0) : nrf;
                var sc    = cd.regrow ? usedF : h;
                tc += sc * cd.buy;
                tr += h  * cd.sell;
            });

            var tfu = pd.length > 0
                ? (regrowIds.reduce(function (s, id) { return s + (afe ? (afe[id] || 0) : 0); }, 0) + nrf)
                : 0;

            return { afe: afe, nrFields: nrf, ar: ar, planData: pd,
                     harvestsBy: hBy, totalCost: tc, totalRevenue: tr, totalFieldsUsed: tfu };
        }

        /* ----- Primeira alocação ------------------------------------------ */
        var R = _doAlloc(totalFields);

        /* ----- Restrição de orçamento ------------------------------------- */
        // Se o custo total excede o budget, escala proporcionalmente o número
        // de campos (custos são lineares em totalFields) e refaz a alocação.
        if (isFinite(budget) && R.totalCost > budget && R.totalCost > 0) {
            var scaledTotal = Math.max(ids.length,
                                       Math.floor(totalFields * budget / R.totalCost));
            R = _doAlloc(scaledTotal);
        }

        var allFieldsEq      = R.afe;
        var nrFields         = R.nrFields;
        var allocResult      = R.ar;
        var planData         = R.planData;
        var harvestsBy       = R.harvestsBy;
        var totalCost        = R.totalCost;
        var totalRevenue     = R.totalRevenue;
        var totalFieldsUsed  = R.totalFieldsUsed;
        profFields           = allocResult ? allocResult.alloc : null;

        var hVals = ids.map(function (id) { return harvestsBy[id] || 0; });
        var minH  = hVals.length ? Math.min.apply(null, hVals) : 0;
        var maxH  = hVals.length ? Math.max.apply(null, hVals) : 0;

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
                    var cd   = p.crop;
                    var h    = harvestsBy[p.id] || 0;
                    var usedF = allFieldsEq ? (allFieldsEq[p.id] || 0) : (p.isRegrow ? p.fields : 0);
                    var sc    = cd.regrow ? usedF : h;
                    var cost  = sc * cd.buy;
                    return {
                        id:          p.id,
                        name:        p.name,
                        crop:        cd,
                        isRegrow:    p.isRegrow,
                        profileMode: !!p.profileMode,
                        fields:      p.fields,
                        cycles:      p.cycles,
                        harvests:    h,
                        cost:        cost,
                        profit:      h * cd.sell - cost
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

        // (fieldDays calculado pelo engine, este bloco apenas para comentário)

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

        // Monta grid unificado (regrow + non-regrow)
        var startOffset  = result.startDay - result.seasonStart;
        _state.gridData  = _buildFullGrid(result, result.seasonDays, startOffset);

        _renderResult(result.summary, totalFields, budget, result);
    }

    /* ── Renderizar resultado ────────────────────────────────────────────── */
    function _renderResult(summary, maxFields, budget, result) {
        var hasProfileMode = summary.perCrop.some(function (c) { return c.profileMode; });
        var camposLabel    = hasProfileMode ? 'Plantios*' : 'Campos';

        var rows = summary.perCrop.map(function (c) {
            var cls  = c.profit >= 0 ? 'ap-pos' : 'ap-neg';
            var sign = c.profit >= 0 ? '+' : '';
            var tag  = c.isRegrow
                ? ' <small style="opacity:.7">(regrow)</small>'
                : (c.profileMode ? ' <small style="opacity:.7">(encadeado)</small>' : '');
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

        var footNote = hasProfileMode
            ? '<p class="ap-chart-stats" style="margin-top:8px">* <b>Plantios</b>: quantas vezes a cultura é plantada ao longo da temporada. Os ' + maxFields + ' campos físicos são compartilhados — cada campo planta sequências de culturas diferentes.</p>'
            : '';

        document.getElementById('ap-result-table').innerHTML =
            '<table class="ap-table"><thead><tr>' +
            '<th>Cultura</th><th>' + camposLabel + '</th><th>Ciclos</th>' +
            '<th>Colheitas</th><th>Custo</th><th>Lucro</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table>' + footNote;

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
                _renderFieldChart(gd, res.seasonDays, startOffset, res.planData, container);
            }
        }, 80);
    }

    /* ── Aplicar ao plano ────────────────────────────────────────────────── */
    function applyPlan() {
        var result = _state.engineResult;
        if (!result || !result.planData) return;

        var p        = window.planner;
        var startDay = _state.startDay;

        // ── Regrow: planta uma vez, a cultura rebrota sozinha ────────────────
        result.planData.forEach(function (c) {
            if (!c.isRegrow) return;
            (function (id, amt) {
                var np = {
                    crop_id:  id,
                    amount:   amt,
                    get_data: function () { return { crop: id, amount: amt }; }
                };
                p.cyear.add_plan(np, startDay, false);
            }(c.id, c.fields));
        });

        // ── Non-regrow: reconstrói os dias exatos de plantio por cultura ─────
        // Usa a mesma sequência que _buildFullGrid para que o calendário
        // reflita exatamente o que aparece no gráfico de campos.
        var profiles  = result.profiles       || [];
        var profAlloc = result.profAlloc      || [];
        var growNR    = result.growNR         || [];
        var nrIds     = result.nonRegrowIds   || [];
        var nNR       = nrIds.length;

        if (nNR > 0 && profiles.length > 0) {
            // Mesma ordem de culturas usada na renderização do grid
            var sortedIdx = [];
            for (var i = 0; i < nNR; i++) sortedIdx.push(i);
            sortedIdx.sort(function (a, b) { return growNR[b] - growNR[a]; });

            // plantMap[cropId][dayAbsoluto] = totalCampos
            var plantMap = {};
            nrIds.forEach(function (id) { plantMap[id] = {}; });

            for (var j = 0; j < profiles.length; j++) {
                if (!profAlloc[j]) continue;
                var prof  = profiles[j];
                var count = profAlloc[j];

                // Sequência do perfil: culturas mais longas primeiro
                var seq = [];
                sortedIdx.forEach(function (si) {
                    for (var k = 0; k < prof[si]; k++) seq.push(si);
                });

                // Calcula o dia absoluto de cada plantio na sequência
                var offset = 0;
                for (var s = 0; s < seq.length; s++) {
                    var nrIdx  = seq[s];
                    var cropId = nrIds[nrIdx];
                    var absDay = startDay + offset;
                    plantMap[cropId][absDay] = (plantMap[cropId][absDay] || 0) + count;
                    offset += growNR[nrIdx];
                }
            }

            // Envia cada (cultura, dia, campos) para o calendário
            nrIds.forEach(function (cropId) {
                var days = Object.keys(plantMap[cropId])
                    .map(Number)
                    .sort(function (a, b) { return a - b; });
                days.forEach(function (d) {
                    (function (id, day, amt) {
                        var np = {
                            crop_id:  id,
                            amount:   amt,
                            get_data: function () { return { crop: id, amount: amt }; }
                        };
                        p.cyear.add_plan(np, day, false);
                    }(cropId, d, plantMap[cropId][d]));
                });
            });
        }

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
