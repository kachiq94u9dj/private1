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
