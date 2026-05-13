/* ============================================================
   AUTO PLANNER — Stardew Valley Crop Planner
   Depende de: window.planner (Angular controller exposto como global)
   ============================================================ */

var AutoPlanner = (function () {
    'use strict';

    var _state = {
        startDay:   1,
        season:     null,
        goalSlider: 50,
        resultPlan: null
    };

    // ── Math helpers ──────────────────────────────────────────────────────────
    function _gcd(a, b) { return b === 0 ? a : _gcd(b, a % b); }
    function _lcm(a, b) { return (a * b) / _gcd(a, b); }

    /**
     * Calcula quantas colheitas 1 campo produz a partir de startDay até o fim
     * da temporada.
     *  - Não-regrow: replantio imediato a cada colheita
     *  - Regrow: planta 1x, colhe a cada crop.regrow dias
     */
    function _calcCycles(startDay, crop, seasonEnd) {
        var firstHarvest = startDay + crop.grow;
        if (firstHarvest > seasonEnd) return 0;

        if (crop.regrow) {
            var harvests = 1;
            var day = firstHarvest + crop.regrow;
            while (day <= seasonEnd) { harvests++; day += crop.regrow; }
            return harvests;
        }

        var count = 0;
        var day = startDay;
        while (day + crop.grow <= seasonEnd) { count++; day += crop.grow; }
        return count;
    }

    // ── Open modal ────────────────────────────────────────────────────────────
    function open() {
        var p = window.planner;
        if (!p || !p.cseason) return;

        _state.startDay = p.cdate;
        _state.season   = p.cseason;

        // Fechar o modal Bootstrap do crop planner antes de abrir o overlay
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

        // Aguardar o modal Bootstrap fechar antes de exibir o overlay
        setTimeout(function () {
            document.getElementById('ap-modal-overlay').style.display = 'flex';
        }, 350);
    }

    function close() {
        document.getElementById('ap-modal-overlay').style.display = 'none';
    }

    // ── Crop selector ─────────────────────────────────────────────────────────
    function _renderCropSelector() {
        var p         = window.planner;
        var seasonId  = _state.season.id;
        var startDay  = _state.startDay;
        var seasonEnd = _state.season.end;

        var crops = p.crops_list.filter(function (c) {
            return c.seasons.indexOf(seasonId) !== -1 &&
                   !c.wild &&
                   _calcCycles(startDay, c, seasonEnd) > 0;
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
            '🌾 Somente colheitas iguais (sem desperdício)',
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
        [].forEach.call(
            document.querySelectorAll('#ap-crop-selector input'),
            function (el) { el.checked = true; }
        );
    }

    function deselectAll() {
        [].forEach.call(
            document.querySelectorAll('#ap-crop-selector input'),
            function (el) { el.checked = false; }
        );
    }

    // ── Calculate ─────────────────────────────────────────────────────────────
    function calculate() {
        var fieldsInput = document.getElementById('ap-input-fields').value;
        var budgetInput = document.getElementById('ap-input-budget').value;
        var maxFields   = fieldsInput ? parseInt(fieldsInput, 10) : 247;
        var budget      = budgetInput ? parseFloat(budgetInput) : Infinity;
        var goal        = _state.goalSlider;
        var startDay    = _state.startDay;
        var seasonEnd   = _state.season.end;

        var checked = [].slice.call(
            document.querySelectorAll('#ap-crop-selector input:checked')
        );
        if (checked.length === 0) {
            alert('Selecione ao menos uma cultura.');
            return;
        }

        var enriched = checked.map(function (el) {
            var c = window.planner.crops[el.value];
            if (!c) return null;
            var cycles       = _calcCycles(startDay, c, seasonEnd);
            if (cycles === 0) return null;
            var plantings    = c.regrow ? 1 : cycles;
            var costPerField = c.buy * plantings;
            var revPerField  = c.sell * cycles;
            var profitPerF   = revPerField - costPerField;
            var profitRate   = costPerField > 0
                ? profitPerF / costPerField
                : profitPerF;
            return {
                id: c.id, name: c.name, crop: c,
                cycles: cycles, isRegrow: !!c.regrow,
                costPerField: costPerField,
                revenuePerField: revPerField,
                profitPerField: profitPerF,
                profitRate: profitRate
            };
        }).filter(Boolean);

        if (enriched.length === 0) {
            alert('Nenhuma cultura viável para este dia/temporada.');
            return;
        }

        var plan = _optimize(enriched, maxFields, budget, goal);
        _state.resultPlan = plan;
        _renderResult(plan, budget, maxFields);
    }

    // ── Optimizer ─────────────────────────────────────────────────────────────
    function _optimize(crops, maxFields, budget, goal) {
        var wEqual  = (100 - goal) / 100;
        var wProfit = goal / 100;

        // ── No-waste equal-harvest allocation ─────────────────────────────────
        // Garante que fields_i * cycles_i ≈ T para todas as culturas.
        // T = maxFields / Sum(1/cycles_i)
        // Campos com menos colheitas por campo (cresce lento) recebem mais campos.
        var sumInvCycles = crops.reduce(function (s, c) {
            return s + 1 / c.cycles;
        }, 0);
        var T = sumInvCycles > 0 ? maxFields / sumInvCycles : maxFields / crops.length;

        var equalFields = {};
        crops.forEach(function (c) {
            equalFields[c.id] = Math.max(1, Math.floor(T / c.cycles));
        });

        // Distribuir campos restantes: adicionar ao crop com menor total de colheitas
        var usedFields = Object.keys(equalFields).reduce(function (s, k) {
            return s + equalFields[k];
        }, 0);
        var remaining = maxFields - usedFields;
        var guard = 0;
        while (remaining > 0 && guard++ < crops.length * 4) {
            var minCrop = crops.reduce(function (best, c) {
                return (equalFields[c.id] * c.cycles) < (equalFields[best.id] * best.cycles)
                    ? c : best;
            }, crops[0]);
            equalFields[minCrop.id]++;
            remaining--;
        }

        // Modo lucro: proporcional ao profitRate
        var totalRate = crops.reduce(function (s, c) {
            return s + Math.max(0.001, c.profitRate);
        }, 0);
        var profitFields = {};
        crops.forEach(function (c) {
            profitFields[c.id] = Math.max(1,
                Math.floor((Math.max(0.001, c.profitRate) / totalRate) * maxFields));
        });
        _scaleToBudget(profitFields, crops, budget);

        // Blend
        var result = {};
        crops.forEach(function (c) {
            var fe = equalFields[c.id]  || 1;
            var fp = profitFields[c.id] || 1;
            result[c.id] = Math.max(1, Math.round(fe * wEqual + fp * wProfit));
        });

        _scaleToFields(result, maxFields);
        _scaleToBudget(result, crops, budget);

        return crops.map(function (c) {
            var f = result[c.id] || 0;
            return {
                id: c.id, name: c.name, crop: c.crop,
                fieldsAssigned: f,
                cycles: c.cycles, isRegrow: c.isRegrow,
                totalHarvests: f * c.cycles,
                totalCost:     f * c.costPerField,
                totalRevenue:  f * c.revenuePerField,
                totalProfit:   f * c.profitPerField
            };
        });
    }

    function _scaleToFields(result, maxFields) {
        var total = Object.keys(result).reduce(function (s, k) {
            return s + result[k];
        }, 0);
        if (total > maxFields) {
            var ratio = maxFields / total;
            Object.keys(result).forEach(function (k) {
                result[k] = Math.max(1, Math.floor(result[k] * ratio));
            });
        }
    }

    function _scaleToBudget(result, crops, budget) {
        if (!isFinite(budget)) return;
        var costMap = {};
        crops.forEach(function (c) { costMap[c.id] = c.costPerField; });
        var totalCost = Object.keys(result).reduce(function (s, id) {
            return s + result[id] * (costMap[id] || 0);
        }, 0);
        var guard = 0;
        while (totalCost > budget && guard++ < 2000) {
            var maxId = Object.keys(result).sort(function (a, b) {
                return result[b] - result[a];
            })[0];
            if (result[maxId] <= 1) break;
            result[maxId]--;
            totalCost -= costMap[maxId] || 0;
        }
    }

    // ── Render result ─────────────────────────────────────────────────────────
    function _renderResult(plan, budget, maxFields) {
        var totalFields  = plan.reduce(function (s, c) { return s + c.fieldsAssigned; }, 0);
        var totalCost    = plan.reduce(function (s, c) { return s + c.totalCost;    }, 0);
        var totalRevenue = plan.reduce(function (s, c) { return s + c.totalRevenue; }, 0);
        var totalProfit  = plan.reduce(function (s, c) { return s + c.totalProfit;  }, 0);

        var rows = plan.map(function (c) {
            var cls  = c.totalProfit >= 0 ? 'ap-pos' : 'ap-neg';
            var sign = c.totalProfit >= 0 ? '+' : '';
            var tag  = c.isRegrow ? ' <small style="opacity:.7">(regrow)</small>' : '';
            return '<tr>' +
                '<td><img src="' + c.crop.get_image(false) +
                    '" width="20" style="image-rendering:pixelated;vertical-align:middle"/> ' +
                    c.name + tag + '</td>' +
                '<td>' + c.fieldsAssigned + '</td>' +
                '<td>' + c.cycles + 'x</td>' +
                '<td>' + c.totalHarvests + '</td>' +
                '<td>' + c.totalCost.toLocaleString() + 'g</td>' +
                '<td class="' + cls + '">' + sign + c.totalProfit.toLocaleString() + 'g</td>' +
                '</tr>';
        }).join('');

        document.getElementById('ap-result-table').innerHTML =
            '<table class="ap-table">' +
            '<thead><tr>' +
            '<th>Cultura</th><th>Campos</th><th>Ciclos</th>' +
            '<th>Colheitas</th><th>Custo</th><th>Lucro</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table>';

        var budgetStr       = isFinite(budget) ? budget.toLocaleString() + 'g' : '∞';
        var tpCls  = totalProfit >= 0 ? 'ap-pos' : 'ap-neg';
        var tpSign = totalProfit >= 0 ? '+' : '';

        document.getElementById('ap-result-summary').innerHTML =
            '<div class="ap-summary">' +
            '<span>Campos: <b>' + totalFields + ' / ' + maxFields + '</b></span>' +
            '<span>Gasto: <b>' + totalCost.toLocaleString() + 'g / ' + budgetStr + '</b></span>' +
            '<span>Receita: <b>' + totalRevenue.toLocaleString() + 'g</b></span>' +
            '<span>Lucro: <b class="' + tpCls + '">' + tpSign + totalProfit.toLocaleString() + 'g</b></span>' +
            '</div>';

        document.getElementById('ap-result').style.display = 'block';
    }

    // ── Apply plan ────────────────────────────────────────────────────────────
    function applyPlan() {
        if (!_state.resultPlan) return;
        var p        = window.planner;
        var startDay = _state.startDay;

        _state.resultPlan.forEach(function (c) {
            if (c.fieldsAssigned <= 0) return;
            var np = {
                crop_id: c.id,
                amount:  c.fieldsAssigned,
                get_data: function () {
                    return { crop: c.id, amount: c.fieldsAssigned };
                }
            };
            // auto_replant=true: o planner cuida de todos os replantios
            // Para regrow, planta 1x e o planner gerencia a re-colheita
            p.cyear.add_plan(np, startDay, !c.isRegrow);
        });

        // Atualizar a UI do AngularJS
        try {
            angular.element(
                document.querySelector('[ng-controller]')
            ).scope().$apply();
        } catch (e) { /* digest já em andamento ou Angular indisponível */ }

        close();
        // Fechar também o modal Bootstrap principal
        try { $('#crop_planner').modal('hide'); } catch (e) { /* ignore */ }
    }

    // ── Public API ────────────────────────────────────────────────────────────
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
