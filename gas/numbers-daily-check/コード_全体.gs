/**
 * 数値毎日チェック － 日次スナップショット自動追記
 *
 * 【設計方針】
 * ・列番号を直接書かず「見出し名」で列を探すため、大元の表に列を挿入しても壊れません。
 * ・見出し行も自動検出するので、上に行を足しても壊れません。
 * ・ログはクォーターごとに別タブ（推移ログ_4Q など）。シート1のA列の「2026-4Q」で判定します。
 * ・エラー値や範囲外の率が出た日は書き込まずにスキップします。
 * ・全体の記録が終わったあと、個人別の記録（個人推移ログ_4Q など）も続けて行います。
 *
 * 【実行順】
 *   1. checkConfig()          … 設定が合っているか確認（何も書き換えません）
 *   2. appendDailySnapshot()  … 本日分を追記（毎日の自動実行対象。個人別の記録もここから呼ばれます）
 *   3. createDailyTrigger()   … 毎日の自動実行トリガーを設置
 *   4. showChartDataLabels()  … 既存グラフに数値ラベルを表示
 *      rebuildDailyChart()    … 数値ラベル付きグラフを作り直す
 */

// ============================================================
// 設定（ここだけ環境に合わせて直す）
// ============================================================
const CONFIG = {
  SRC_SHEET_NAME: 'シート1',      // 大元のKPI表があるシート名（CS戦略マスターをIMPORTRANGE）
  LOG_SHEET_PREFIX: '推移ログ_',   // クォーターごとのログタブ名の頭（例: 推移ログ_4Q）
  LEGACY_LOG_SHEET_NAME: '推移ログ', // 3Qまでのログタブ（今後は書き込まない）
  SRC_HEADER_ROW: 0,              // 見出し行。0 = 自動検出（HEADER_ANCHOR のある行を探す）
  HEADER_ANCHOR: '新規リード',      // 見出し行を見つける目印
  TOTAL_ROW_LABEL: '全体',         // A列でこのラベルの行を集計対象にする
  UNIT_ALL_LABEL: 'ALL',          // ユニット別(面談経由)の合計行を探すラベル
  MEMBER_END_LABEL: 'ユニット別(面談経由)', // 個人行はこのラベルの手前まで
  RIRIKO_COUNT_CELL: 'K16',       // リリコ 件数
  RIRIKO_RATE_CELL:  'K17',       // リリコ 率
  IS_BALL_COUNT_CELL: 'L16',      // ISボール 件数
  IS_BALL_RATE_CELL:  'L17',      // ISボール 率
  TRIGGER_HOUR: 19,               // 自動実行する時刻（時）
};

// 推移ログの列構成（この順で並びます）
const LOG_COLUMNS = [
  '日付',
  '対面談成約率',
  '対リード申込率(最終接点日付)',
  '新規リード(累計)',
  '新規リード(前日比)',
  '1次面談キャンセル(累計)',
  '1次面談キャンセル(前日比)',
  '2次面談キャンセル(累計)',
  '2次面談キャンセル(前日比)',
  '対長期リードPH申込率',
  '対長期リード欧米申込率(2ヶ国含)',
  '1次面談キャンセル率',
  '2次面談キャンセル率',
  'リリコ率',
  'ISボール率',
];

// 大元表から取ってくる見出し名（大元の見出しと一致させる）
const SRC = {
  seiyaku:     '対面談成約率',
  moushikomi:  '対リード申込率(最終接点日付)',
  shinkiLead:  '新規リード',
  mendanSuu:   '面談実施数',
  cancel1:     '1次面談キャンセル',
  cancel2:     '2次面談キャンセル',
  chokiPH:     '対長期リードPH申込率',
  chokiOubei2: '対長期リード欧米申込率_2ヶ国含',   // ★2ヶ国含む方（BH列）
};

// 表示形式（1始まりの列番号）
const PERCENT1_COLS = [2, 3, 10, 11];      // 0.0%
const PERCENT2_COLS = [12, 13, 14, 15];    // 0.00%
const COUNT_COLS    = [4, 5, 6, 7, 8, 9];  // #,##0

// 数値ラベル付きグラフに描画する列（LOG_COLUMNS の名前で指定）
const CHART_SERIES = ['対面談成約率', '対リード申込率(最終接点日付)'];

// ============================================================
// 1. 設定確認
// ============================================================
function checkConfig() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const out = [];

  out.push('■ シート一覧: ' + ss.getSheets().map(s => s.getName()).join(' / '));

  const src = ss.getSheetByName(CONFIG.SRC_SHEET_NAME);
  if (!src) {
    out.push('✗ 大元シート「' + CONFIG.SRC_SHEET_NAME + '」が見つかりません');
    Logger.log(out.join('\n'));
    return;
  }
  out.push('✓ 大元シート: ' + CONFIG.SRC_SHEET_NAME);

  const hRow = headerRow_(src);
  const headers = readHeaders_(src);
  out.push('✓ 見出し行: ' + hRow + '行目');

  out.push('■ 見出し行で見つかった列:');
  Object.keys(SRC).forEach(k => {
    const col = findColSafe_(headers, SRC[k]);
    out.push(col
      ? '  ✓ ' + SRC[k] + ' → ' + colLetter_(col) + '列'
      : '  ✗ ' + SRC[k] + ' が見つかりません');
  });

  const totalRow = findTotalRowSafe_(src);
  out.push(totalRow
    ? '✓ 集計行「' + CONFIG.TOTAL_ROW_LABEL + '」: ' + totalRow + '行目'
    : '✗ 集計行「' + CONFIG.TOTAL_ROW_LABEL + '」が見つかりません');

  const all = src.getRange(1, 1, src.getLastRow(), src.getLastColumn()).getValues();
  const unitRow = findUnitAllRow_(all);
  out.push(unitRow
    ? '✓ ユニット合計行「' + CONFIG.UNIT_ALL_LABEL + '」: ' + unitRow + '行目'
    : '✗ ユニット合計行「' + CONFIG.UNIT_ALL_LABEL + '」が見つかりません');

  const mem = findMemberRows_(src, all);
  out.push('✓ 個人行: ' + mem.start + '〜' + mem.end + '行目');

  out.push('■ リリコ / ISボール:');
  out.push('  ' + CONFIG.RIRIKO_RATE_CELL + ' = ' + src.getRange(CONFIG.RIRIKO_RATE_CELL).getDisplayValue());
  out.push('  ' + CONFIG.IS_BALL_RATE_CELL + ' = ' + src.getRange(CONFIG.IS_BALL_RATE_CELL).getDisplayValue());

  const logName = logSheetName_(src);
  const log = ss.getSheetByName(logName);
  out.push(log
    ? '✓ 書き込み先の推移ログ: ' + logName + '（現在の見出し: ' +
      log.getRange(1, 1, 1, Math.max(1, log.getLastColumn())).getValues()[0].join(' | ') + '）'
    : '△ 書き込み先「' + logName + '」はまだ無いので、次回の実行で自動作成されます');

  Logger.log(out.join('\n'));
}

// ============================================================
// 2. 本日分を追記
// ============================================================
function appendDailySnapshot() {
  const ss  = SpreadsheetApp.getActiveSpreadsheet();
  const src = ss.getSheetByName(CONFIG.SRC_SHEET_NAME);
  if (!src) throw new Error('大元シート「' + CONFIG.SRC_SHEET_NAME + '」が見つかりません');

  const log     = ensureLogSheet_(ss, logSheetName_(src));
  const headers = readHeaders_(src);
  const all     = src.getRange(1, 1, src.getLastRow(), src.getLastColumn()).getValues();

  const totalRow = findTotalRow_(src);
  const unitRow  = findUnitAllRow_(all);

  const colOf     = name => findCol_(headers, name);
  const totalVals = all[totalRow - 1];
  const pickTotal = name => totalVals[colOf(name) - 1];
  const pickUnit  = name => (unitRow ? all[unitRow - 1][colOf(name) - 1] : '');

  const tz    = ss.getSpreadsheetTimeZone();
  const today = Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd');

  // 個人行の1次・2次キャンセル数を合計
  const mem   = findMemberRows_(src, all);
  const c1Col = colOf(SRC.cancel1);
  const c2Col = colOf(SRC.cancel2);
  let cancel1 = 0, cancel2 = 0;
  for (let r = mem.start; r <= mem.end; r++) {
    const a = toNum_(all[r - 1][c1Col - 1]);
    const b = toNum_(all[r - 1][c2Col - 1]);
    if (a !== null) cancel1 += a;
    if (b !== null) cancel2 += b;
  }

  const shinki = toNum_(pickTotal(SRC.shinkiLead));
  const mendan = toNum_(pickTotal(SRC.mendanSuu));

  // 直近行（本日行を除く）から前日比を計算
  const prev = getLastDataRow_(log, today);
  const diff = (cur, before) => (cur !== null && before !== null) ? cur - before : '';
  const prevShinki  = prev ? toNum_(prev[3]) : null;
  const prevCancel1 = prev ? toNum_(prev[5]) : null;
  const prevCancel2 = prev ? toNum_(prev[7]) : null;

  const record = [
    today,
    pickTotal(SRC.seiyaku),
    pickTotal(SRC.moushikomi),
    shinki === null ? '' : shinki,
    diff(shinki, prevShinki),
    cancel1,
    diff(cancel1, prevCancel1),
    cancel2,
    diff(cancel2, prevCancel2),
    pickUnit(SRC.chokiPH),
    pickUnit(SRC.chokiOubei2),
    mendan ? cancel1 / mendan : '',
    mendan ? cancel2 / mendan : '',
    src.getRange(CONFIG.RIRIKO_RATE_CELL).getValue(),
    src.getRange(CONFIG.IS_BALL_RATE_CELL).getValue(),
  ];

  // ★ 値がおかしい日は書き込まない（クォーター切り替え中・IMPORTRANGE読み込み中など）
  const problems = validateRecord_(record);
  if (problems.length) {
    Logger.log('⚠ ' + today + ' は値が不正なため書き込みをスキップしました:\n  ' + problems.join('\n  '));
    return;
  }

  const targetRow = findRowByDate_(log, today) || log.getLastRow() + 1;
  log.getRange(targetRow, 1, 1, record.length).setValues([record]);
  applyFormats_(log);

  Logger.log('追記完了: ' + today + ' (' + targetRow + '行目)');

  // ★ 続けて個人別の記録（個人推移ログ_4Q など）。ここでエラーが出ても全体の記録には影響しない
  try { recordPersonalDailyLog(); } catch (e) { Logger.log('個人推移ログでエラー: ' + e); }
}

// ============================================================
// 3. 毎日の自動実行トリガー
// ============================================================
function createDailyTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'appendDailySnapshot')
    .forEach(t => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('appendDailySnapshot')
    .timeBased()
    .atHour(CONFIG.TRIGGER_HOUR)
    .everyDays(1)
    .create();

  Logger.log('毎日 ' + CONFIG.TRIGGER_HOUR + '時台に自動実行するトリガーを設置しました');
}

// ============================================================
// 4. グラフに数値（データラベル）を表示
// ============================================================
function showChartDataLabels() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const report = [];

  ss.getSheets().forEach(sheet => {
    sheet.getCharts().forEach((chart, idx) => {
      const series = readSeriesOption_(chart);
      const n = Math.max(countSeries_(chart), Object.keys(series).length, 1);

      for (let i = 0; i < n; i++) {
        series[i] = series[i] || {};
        series[i].dataLabel = 'value';
      }

      const updated = chart.modify()
        .setOption('series', series)
        .setOption('annotations', {
          alwaysOutside: true,
          highContrast: true,
          stem: { color: 'transparent' },
          textStyle: { fontSize: 10, color: '#333333', auraColor: '#ffffff' },
        })
        .setOption('focusTarget', 'category')
        .build();

      sheet.updateChart(updated);
      report.push('✓ ' + sheet.getName() + ' のグラフ ' + (idx + 1) + ' (系列 ' + n + ' 本)');
    });
  });

  Logger.log(report.length
    ? 'データラベルを表示しました:\n' + report.join('\n')
    : 'グラフが見つかりませんでした');
}

/**
 * 推移ログから、数値ラベル付きの折れ線グラフを作り直します。
 * CHART_SERIES で指定した列だけを描画します。
 */
function rebuildDailyChart() {
  const ss  = SpreadsheetApp.getActiveSpreadsheet();
  const src = ss.getSheetByName(CONFIG.SRC_SHEET_NAME);
  const logName = logSheetName_(src);
  const log = ss.getSheetByName(logName);
  if (!log) throw new Error('推移ログシート「' + logName + '」が見つかりません');

  const lastRow = log.getLastRow();
  if (lastRow < 2) throw new Error('推移ログにデータがありません');

  log.getCharts().forEach(c => log.removeChart(c));

  let builder = log.newChart()
    .setChartType(Charts.ChartType.LINE)
    .addRange(log.getRange(1, 1, lastRow, 1));

  const series = {};
  CHART_SERIES.forEach((name, i) => {
    const col = LOG_COLUMNS.indexOf(name) + 1;
    if (col < 1) throw new Error('列「' + name + '」が推移ログにありません');
    builder = builder.addRange(log.getRange(1, col, lastRow, 1));
    series[i] = { dataLabel: 'value', labelInLegend: name };
  });

  const chart = builder
    .setPosition(2, LOG_COLUMNS.length + 2, 0, 0)
    .setNumHeaders(1)
    .setOption('title', '日次推移')
    .setOption('series', series)
    .setOption('annotations', {
      alwaysOutside: true,
      highContrast: true,
      stem: { color: 'transparent' },
      textStyle: { fontSize: 10, color: '#333333', auraColor: '#ffffff' },
    })
    .setOption('legend', { position: 'top' })
    .setOption('pointSize', 4)
    .setOption('curveType', 'none')
    .setOption('focusTarget', 'category')
    .setOption('width', 900)
    .setOption('height', 420)
    .build();

  log.insertChart(chart);
  Logger.log('数値ラベル付きグラフを作成しました (系列: ' + CHART_SERIES.join(' / ') + ')');
}

// ============================================================
// ヘルパー
// ============================================================
function norm_(v) {
  return String(v == null ? '' : v)
    .replace(/（/g, '(').replace(/）/g, ')')
    .replace(/\s+/g, '')
    .trim();
}

let _headerRowCache = null;

function headerRow_(src) {
  if (CONFIG.SRC_HEADER_ROW > 0) return CONFIG.SRC_HEADER_ROW;
  if (_headerRowCache) return _headerRowCache;
  const maxScan = Math.min(10, src.getLastRow());
  const vals = src.getRange(1, 1, maxScan, src.getLastColumn()).getValues();
  for (let r = 0; r < vals.length; r++) {
    for (let c = 0; c < vals[r].length; c++) {
      if (norm_(vals[r][c]) === norm_(CONFIG.HEADER_ANCHOR)) {
        _headerRowCache = r + 1;
        return _headerRowCache;
      }
    }
  }
  throw new Error('見出し行を自動検出できませんでした。CONFIG.SRC_HEADER_ROW に行番号を直接指定してください。');
}

function readHeaders_(src) {
  return src.getRange(headerRow_(src), 1, 1, src.getLastColumn()).getValues()[0];
}

function findColSafe_(headers, name) {
  const target = norm_(name);
  for (let i = 0; i < headers.length; i++) {
    if (norm_(headers[i]) === target) return i + 1;
  }
  return null;
}

function findCol_(headers, name) {
  const col = findColSafe_(headers, name);
  if (col) return col;
  throw new Error(
    '見出し「' + name + '」が ' + CONFIG.SRC_SHEET_NAME + ' の見出し行に見つかりません。\n' +
    '見つかった見出し: ' + headers.map(norm_).filter(String).join(' / ')
  );
}

function findTotalRowSafe_(src) {
  const col = src.getRange(1, 1, src.getLastRow(), 1).getValues();
  for (let i = headerRow_(src); i < col.length; i++) {
    if (norm_(col[i][0]) === norm_(CONFIG.TOTAL_ROW_LABEL)) return i + 1;
  }
  return null;
}

function findTotalRow_(src) {
  const row = findTotalRowSafe_(src);
  if (row) return row;
  throw new Error('A列に「' + CONFIG.TOTAL_ROW_LABEL + '」の行が見つかりません');
}

// ユニット別(面談経由)の合計「ALL」がある行を探す
function findUnitAllRow_(all) {
  const target = norm_(CONFIG.UNIT_ALL_LABEL).toUpperCase();
  for (let r = 0; r < all.length; r++) {
    for (let c = 0; c < all[r].length; c++) {
      if (norm_(all[r][c]).toUpperCase() === target) return r + 1;
    }
  }
  return null;
}

// 個人行（見出し行の次〜ユニット別行の手前）
function findMemberRows_(src, all) {
  const start = headerRow_(src) + 1;
  let end = start - 1;
  for (let r = start; r <= all.length; r++) {
    const a = norm_(all[r - 1][0]);
    if (a === '') break;
    if (a === norm_(CONFIG.MEMBER_END_LABEL)) break;
    if (a === norm_(CONFIG.TOTAL_ROW_LABEL)) break;
    if (a.indexOf('ユニット') >= 0) break;
    end = r;
  }
  if (end < start) end = start;
  return { start: start, end: end };
}

function toNum_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[,\s%]/g, ''));
  return isNaN(n) ? null : n;
}

function colLetter_(col) {
  let s = '';
  while (col > 0) {
    const m = (col - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    col = (col - m - 1) / 26;
  }
  return s;
}

/**
 * 書き込み先のログタブ名を決める。
 * シート1の見出し行A列（例: "2026-4Q"）からクォーターを読む。
 * 読めなければ今日の日付から判定する（10〜12月 → 4Q）。
 * 大元が切り替わった日に合わせてタブも切り替わるので、3Qの値と4Qの値が混ざらない。
 */
function logSheetName_(src) {
  let q = null;
  if (src) {
    const label = String(src.getRange(headerRow_(src), 1).getDisplayValue());
    const m = label.match(/([1-4])\s*Q/i);
    if (m) q = Number(m[1]);
  }
  if (!q) q = Math.floor(new Date().getMonth() / 3) + 1;
  return CONFIG.LOG_SHEET_PREFIX + q + 'Q';
}

/**
 * 書き込む前の値チェック。問題があれば理由の配列を返す（空なら OK）。
 * ・#DIV/0! などのエラー値、"Loading..." を検出
 * ・率の列は 0〜100% の範囲外ならNG（10/6 の 491.7% / 235.46% のようなケース）
 */
function validateRecord_(record) {
  const problems = [];
  record.forEach((v, i) => {
    if (typeof v === 'string' && /^#|loading/i.test(v.trim())) {
      problems.push(LOG_COLUMNS[i] + ' がエラー値: ' + v);
    }
  });
  PERCENT1_COLS.concat(PERCENT2_COLS).forEach(c => {
    const v = record[c - 1];
    if (v === '' || v === null) return;
    const n = typeof v === 'number' ? v : toNum_(v) / 100;
    if (n === null || isNaN(n) || n < 0 || n > 1) {
      problems.push(LOG_COLUMNS[c - 1] + ' が範囲外: ' + v);
    }
  });
  return problems;
}

function ensureLogSheet_(ss, name) {
  let log = ss.getSheetByName(name);
  if (!log) {
    log = ss.insertSheet(name);
  }
  const current = log.getRange(1, 1, 1, LOG_COLUMNS.length).getValues()[0];
  if (current.join('|') !== LOG_COLUMNS.join('|')) {
    log.getRange(1, 1, 1, LOG_COLUMNS.length).setValues([LOG_COLUMNS]).setFontWeight('bold');
    log.setFrozenRows(1);
  }
  return log;
}

function getLastDataRow_(log, excludeDate) {
  const last = log.getLastRow();
  if (last < 2) return null;
  const vals = log.getRange(2, 1, last - 1, LOG_COLUMNS.length).getValues();
  for (let i = vals.length - 1; i >= 0; i--) {
    if (!vals[i][0]) continue;
    if (formatDateCell_(log, vals[i][0]) === excludeDate) continue;
    return vals[i];
  }
  return null;
}

function findRowByDate_(log, dateStr) {
  const last = log.getLastRow();
  if (last < 2) return null;
  const vals = log.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < vals.length; i++) {
    if (formatDateCell_(log, vals[i][0]) === dateStr) return i + 2;
  }
  return null;
}

function formatDateCell_(log, v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, log.getParent().getSpreadsheetTimeZone(), 'yyyy/MM/dd');
  }
  return String(v).replace(/-/g, '/').trim();
}

function applyFormats_(log) {
  const last = Math.max(2, log.getLastRow());
  log.getRange(2, 1, last - 1, 1).setNumberFormat('yyyy/mm/dd');
  PERCENT1_COLS.forEach(c => log.getRange(2, c, last - 1, 1).setNumberFormat('0.0%'));
  PERCENT2_COLS.forEach(c => log.getRange(2, c, last - 1, 1).setNumberFormat('0.00%'));
  COUNT_COLS.forEach(c => log.getRange(2, c, last - 1, 1).setNumberFormat('#,##0'));
}

function readSeriesOption_(chart) {
  try {
    const raw = chart.getOptions().get('series');
    if (!raw) return {};
    if (typeof raw === 'string') return JSON.parse(raw) || {};
    const out = {};
    if (Array.isArray(raw)) {
      raw.forEach((v, i) => { out[i] = v || {}; });
    } else if (typeof raw === 'object') {
      Object.keys(raw).forEach(k => { out[k] = raw[k] || {}; });
    }
    return out;
  } catch (e) {
    return {};
  }
}

function countSeries_(chart) {
  let cols = 0;
  chart.getRanges().forEach(r => { cols += r.getNumColumns(); });
  return Math.max(cols - 1, 1);
}


/**
 * 【1回だけ手動実行】旧「推移ログ」から 2026/10/06 以降の行（4Q切り替えで壊れた行）を削除
 */
function cleanupLegacyLogAfterSwitch() {
  const FROM = '2026/10/06';
  const ss  = SpreadsheetApp.getActiveSpreadsheet();
  const log = ss.getSheetByName(CONFIG.LEGACY_LOG_SHEET_NAME);
  if (!log) throw new Error('「' + CONFIG.LEGACY_LOG_SHEET_NAME + '」が見つかりません');
  const last = log.getLastRow();
  if (last < 2) return;
  const vals = log.getRange(2, 1, last - 1, 1).getValues();
  let deleted = 0;
  for (let i = vals.length - 1; i >= 0; i--) {   // 下から消すと行番号がずれない
    const d = formatDateCell_(log, vals[i][0]);
    if (d && d >= FROM) {
      log.deleteRow(i + 2);
      deleted++;
    }
  }
  Logger.log('「' + CONFIG.LEGACY_LOG_SHEET_NAME + '」から ' + deleted + ' 行削除しました（' + FROM + ' 以降）');
}

// 旧関数 recordDaily の不要トリガーを削除
function deleteObsoleteTriggers() {
  const targets = ScriptApp.getProjectTriggers().filter(function(t){ return t.getHandlerFunction() === 'recordDaily'; });
  targets.forEach(function(t){ ScriptApp.deleteTrigger(t); });
  Logger.log('削除した旧トリガー: ' + targets.length + ' 件');
  Logger.log('残りのトリガー: ' + ScriptApp.getProjectTriggers().map(function(t){ return t.getHandlerFunction(); }).join(' / '));
}

/**
 * 数値毎日チェック：個人別の毎日の推移ログ
 *
 * 「シート1」にある担当者ごとの行（高橋(ま)〜石黒）を、毎日そのまま
 * 「個人推移ログ_4Q」タブに1人1行ずつ書き足します。
 * タブはクォーターごとに分かれます（シート1のA列「2026-4Q」で判定。1Qになれば「個人推移ログ_1Q」）。
 *
 * - 既存のスクリプト（推移ログ / 推移ログ_4Q）には一切さわりません。
 *   このファイルを同じApps Scriptプロジェクトに「追加」するだけで動きます。
 * - 列は見出しの文字で探すので、シート1に列が増えてもずれにくくしています。
 * - 担当者は「シート1」のA列から自動で読み取ります（人が増えても自動で増える）。
 * - 同じ日に2回動いた場合は、その日の行を上書きします（重複しません）。
 * - 「前日比」は、その人の前回の記録との差です。
 */

// ===== 設定 =====
const PL_SOURCE_SHEET = 'シート1';
const PL_LOG_SHEET_PREFIX = '個人推移ログ_'; // 後ろにクォーター（4Q など）が付く

// 記録する項目：[ログでの列名, シート1の見出し（改行・空白は無視して比較）, 表示形式]
const PL_METRICS = [
  ['新規リード', '新規リード', '#,##0'],
  ['面談実施数', '面談実施数', '#,##0'],
  ['面談済申込件数', '面談済申込件数', '#,##0'],
  ['対リード面談率', '対リード面談率', '0.0%'],
  ['対面談成約率', '対面談成約率', '0.0%'],
  ['対リード申込率(最終接点日付)', '対リード申込率(最終接点日付)', '0.0%'],
  ['二次面談', '二次面談', '#,##0'],
  ['二次面談実施率', '二次面談実施数', '0.0%'], // シート1の見出しは「二次面談実施数」だが中身は率
  ['1次面談キャンセル', '1次面談キャンセル', '#,##0'],
  ['2次面談キャンセル', '2次面談キャンセル', '#,##0'],
  ['1次面談キャンセル率', '1次面談キャンセル率', '0.0%'],
  ['2次面談キャンセル率', '2次面談キャンセル率', '0.0%'],
  ['速報申込件数(最終接点日付)', '速報申込件数(最終接点日付)', '#,##0'],
  ['週数', '週数', '#,##0'],
  ['TEPPEN ENGLISH', 'TEPPENENGLISH', '#,##0'],
  ['MUST進捗', 'MUST進捗', '0.0%'],
  ['WANT進捗', 'WANT進捗', '0.0%'],
  ['対長期リードPH申込率', '対長期リードPH申込率', '0.0%'],
  ['対長期リード欧米申込率_2ヶ国含', '対長期リード欧米申込率_2ヶ国含', '0.0%'],
];

// 前日比を出す項目（ログでの列名）
const PL_DIFF_METRICS = ['新規リード', '面談実施数', '面談済申込件数', '1次面談キャンセル', '2次面談キャンセル'];

/**
 * メイン：毎日1回動かす関数。
 * 既存の毎日記録する関数の最後に `recordPersonalDailyLog();` を1行足すか、
 * setupPersonalLogTrigger() を1回実行して毎日の自動実行を登録してください。
 */
function recordPersonalDailyLog() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const src = ss.getSheetByName(PL_SOURCE_SHEET);
  if (!src) throw new Error('「' + PL_SOURCE_SHEET + '」タブが見つかりません');

  const values = src.getDataRange().getValues();
  const people = plReadPeople_(values);
  if (people.length === 0) throw new Error('シート1から担当者の行を読み取れませんでした');

  // IMPORTRANGEの読み込み中やエラーの日は書き込まない（おかしな値を残さない）
  const bad = people.filter(function (p) { return typeof p.metrics['新規リード'] !== 'number'; });
  if (bad.length) {
    Logger.log('⚠ 新規リードが数値でない担当がいるため、個人推移ログをスキップしました：' +
      bad.map(function (p) { return p.name + '=' + p.metrics['新規リード']; }).join(' / '));
    return;
  }

  const tz = ss.getSpreadsheetTimeZone();
  const today = Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd');

  const log = plGetOrCreateLogSheet_(ss, plLogSheetName_(values));
  const header = plHeader_();
  const lastRow = log.getLastRow();
  const existing = lastRow > 1
    ? log.getRange(2, 1, lastRow - 1, header.length).getValues()
    : [];

  // その人の「今日より前」の最新の記録（前日比用）
  const prevByName = {};
  existing.forEach(function (r) {
    const d = plDateKey_(r[0], tz);
    if (d && d < today) {
      const name = String(r[1]);
      if (!prevByName[name] || prevByName[name].date <= d) prevByName[name] = { date: d, row: r };
    }
  });

  const newRows = people.map(function (p) {
    const row = [today, p.name];
    PL_METRICS.forEach(function (m) { row.push(p.metrics[m[0]]); });
    const prev = prevByName[p.name];
    PL_DIFF_METRICS.forEach(function (key) {
      const cur = p.metrics[key];
      const idx = header.indexOf(key);
      const before = prev ? prev.row[idx] : '';
      row.push(typeof cur === 'number' && typeof before === 'number' ? cur - before : '');
    });
    return row;
  });

  // 今日の行がすでにあれば消してから書き直す（同じ日に何回動いても1日分だけ残る）
  for (let i = existing.length - 1; i >= 0; i--) {
    if (plDateKey_(existing[i][0], tz) === today) log.deleteRow(i + 2);
  }

  const start = log.getLastRow() + 1;
  plEnsureRows_(log, start + newRows.length - 1);
  log.getRange(start, 1, newRows.length, 1).setNumberFormat('@'); // 日付は文字のまま（先に設定）
  log.getRange(start, 1, newRows.length, header.length).setValues(newRows);
  plApplyFormats_(log, start, newRows.length);
  Logger.log('個人推移ログ 追記完了: ' + today + '（' + log.getName() + '・' + newRows.length + '人）');
}

/** 毎日の自動実行を登録する（1回だけ手で実行）。時刻は下の atHour で変えられます。 */
function setupPersonalLogTrigger() {
  const atHour = 23; // 23時台（スプレッドシートのタイムゾーン）
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'recordPersonalDailyLog') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('recordPersonalDailyLog').timeBased().everyDays(1).atHour(atHour).create();
}

// ===== ここから下は内部用 =====

function plNorm_(s) {
  return String(s)
    .replace(/[\s　]/g, '')
    .replace(/（/g, '(').replace(/）/g, ')');
}

function plHeader_() {
  const h = ['日付', '担当'];
  PL_METRICS.forEach(function (m) { h.push(m[0]); });
  PL_DIFF_METRICS.forEach(function (k) { h.push(k + '(前日比)'); });
  return h;
}

/** シート1から担当者ごとの数値を読む */
function plReadPeople_(values) {
  // 見出し行：B列が「新規リード」の最初の行
  let headerRow = -1;
  for (let r = 0; r < Math.min(values.length, 10); r++) {
    if (plNorm_(values[r][1]) === '新規リード') { headerRow = r; break; }
  }
  if (headerRow < 0) throw new Error('シート1の見出し行（B列「新規リード」）が見つかりません');

  const headers = values[headerRow].map(plNorm_);
  const colOf = {};
  PL_METRICS.forEach(function (m) {
    const c = headers.indexOf(plNorm_(m[1])); // 同じ見出しが複数ある場合は左の列を使う
    if (c < 0) Logger.log('見出しが見つからないのでスキップ：' + m[1]);
    colOf[m[0]] = c;
  });

  const people = [];
  for (let r = headerRow + 1; r < values.length; r++) {
    const name = String(values[r][0]).trim();
    if (name.indexOf('ユニット') >= 0 || name === '全体') break; // 個人の表はここまで
    if (!name) continue;
    const metrics = {};
    PL_METRICS.forEach(function (m) {
      const c = colOf[m[0]];
      metrics[m[0]] = c >= 0 ? plToNumber_(values[r][c]) : '';
    });
    people.push({ name: name, metrics: metrics });
  }
  return people;
}

/** "40.4%" や "1,040" のような文字が入っていても数値にそろえる */
function plToNumber_(v) {
  if (typeof v === 'number') return v;
  const s = String(v).trim().replace(/,/g, '');
  if (s === '') return '';
  if (/^-?\d+(\.\d+)?%$/.test(s)) return parseFloat(s) / 100;
  if (/^-?\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  return v; // 数値にできないものはそのまま残す
}

function plDateKey_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy/MM/dd');
  const s = String(v).trim();
  return /^\d{4}\/\d{2}\/\d{2}$/.test(s) ? s : '';
}

/** シート1の見出し行A列（例「2026-4Q」）からタブ名を決める。読めなければ今日の月から判定 */
function plLogSheetName_(values) {
  let q = null;
  for (let r = 0; r < Math.min(values.length, 10); r++) {
    if (plNorm_(values[r][1]) === '新規リード') {
      const m = String(values[r][0]).match(/([1-4])\s*Q/i);
      if (m) q = Number(m[1]);
      break;
    }
  }
  if (!q) q = Math.floor(new Date().getMonth() / 3) + 1;
  return PL_LOG_SHEET_PREFIX + q + 'Q';
}

function plGetOrCreateLogSheet_(ss, name) {
  let sh = ss.getSheetByName(name);
  if (sh) return sh;
  sh = ss.insertSheet(name);
  const header = plHeader_();
  sh.getRange(1, 1, 1, header.length).setValues([header])
    .setFontWeight('bold').setBackground('#f3f3f3').setWrap(true);
  sh.setFrozenRows(1);
  sh.setFrozenColumns(2);
  // 担当で絞り込めるように、シート全体にフィルターをかけておく
  sh.getRange(1, 1, sh.getMaxRows(), header.length).createFilter();
  return sh;
}

function plApplyFormats_(sh, startRow, numRows) {
  PL_METRICS.forEach(function (m, i) {
    sh.getRange(startRow, 3 + i, numRows, 1).setNumberFormat(m[2]);
  });
  const diffStart = 3 + PL_METRICS.length;
  sh.getRange(startRow, diffStart, numRows, PL_DIFF_METRICS.length).setNumberFormat('+#,##0;-#,##0;0');
}

/** 行が足りなくなったら、最終行の手前に足す（フィルターの範囲も一緒に広がる） */
function plEnsureRows_(sh, neededLastRow) {
  const max = sh.getMaxRows();
  if (neededLastRow >= max) sh.insertRowsBefore(max, neededLastRow - max + 500);
}
