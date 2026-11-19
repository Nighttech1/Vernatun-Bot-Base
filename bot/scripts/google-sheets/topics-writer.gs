/** Add to the existing bound Apps Script. Keep its existing doGet unchanged. */
var VTOPIC_SPREADSHEET_ID = '1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls';
var VTOPIC_TAB = 'Темы встреч';

function doPost(e) {
  try {
    if (!e || !e.postData || typeof e.postData.contents !== 'string' || e.postData.contents.length > 50000) throw new Error('invalid_request');
    var envelope = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('VERNATUN_TOPICS_WRITE_SECRET');
    if (!secret || secret.length < 32) throw new Error('unauthorized');
    if (envelope.version !== 1 || !Number.isInteger(envelope.timestamp) || Math.abs(Date.now() - envelope.timestamp) > 300000 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(envelope.requestId || '') ||
        typeof envelope.payload !== 'string' || envelope.payload.length > 40000 || !/^[0-9a-f]{64}$/.test(envelope.signature || '')) throw new Error('unauthorized');
    var signed = String(envelope.timestamp) + '\n' + envelope.requestId + '\n' + envelope.payload;
    var expected = Utilities.computeHmacSha256Signature(signed, secret, Utilities.Charset.UTF_8).map(function(b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
    var difference = 0;
    for (var k = 0; k < expected.length; k++) difference |= expected.charCodeAt(k) ^ envelope.signature.charCodeAt(k);
    if (difference !== 0) throw new Error('unauthorized');
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) throw new Error('busy');
    try {
      var cache = CacheService.getScriptCache();
      var cacheKey = 'vtopic:' + envelope.requestId;
      var previous = cache.get(cacheKey);
      if (previous) {
        var record = JSON.parse(previous);
        if (record.signature !== envelope.signature) throw new Error('conflict');
        return vtopicJson_(record.result);
      }
      var request = JSON.parse(envelope.payload);
      if (request && (request.action === 'events_read' || request.action === 'events_apply')) {
        return vtopicJson_(veventsRoute_(request));
      }
      var sheet = SpreadsheetApp.openById(VTOPIC_SPREADSHEET_ID).getSheetByName(VTOPIC_TAB);
      if (!sheet) throw new Error('schema_mismatch');
      var headers = sheet.getRange(2, 1, 1, 6).getDisplayValues()[0];
      if (headers.join('|') !== 'Дата|Время|Место|Тема|Примечание|Статус') throw new Error('schema_mismatch');
      var result = vtopicWrite_(request, sheet);
      SpreadsheetApp.flush();
      if (result.action !== 'read_context') cache.put(cacheKey, JSON.stringify({ signature: envelope.signature, result: result }), 600);
      return vtopicJson_(result);
    } finally { lock.releaseLock(); }
  } catch (error) {
    var known = ['invalid_request', 'unauthorized', 'busy', 'conflict', 'schema_mismatch', 'write_failed_restored', 'write_uncertain'];
    return vtopicJson_({ ok: false, error: known.indexOf(error.message) >= 0 ? error.message : 'internal_error' });
  }
}

function vtopicJson_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function vtopicText_(value, max, allowEmpty) {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()) || /^\s*=/.test(value)) throw new Error('invalid_request');
  return value.trim();
}

// Notes are an immutable footer, including their original whitespace/line breaks.
function vtopicNote_(value) {
  vtopicText_(value, 8000, true);
  return value;
}

function vtopicTopic_(value) {
  var topic = vtopicText_(value, 100, false);
  var count = topic.split(/\s+/).length;
  if (count < 3 || count > 4 || !/[А-Яа-яЁё]/.test(topic) || /[\r\n]/.test(topic)) throw new Error('invalid_request');
  return topic;
}

function vtopicDateKey_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) return Utilities.formatDate(value, 'Europe/Moscow', 'dd.MM.yy');
  if (typeof value !== 'string') return null;
  var match = value.trim().match(/^(\d{2})\.(\d{2})\.(\d{2})$/);
  if (!match) return null;
  var day = Number(match[1]), month = Number(match[2]), year = 2000 + Number(match[3]);
  var date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? match[0] : null;
}

function vtopicWrite_(request, sheet) {
  if (!request || !['read_context', 'fill_empty_rows', 'replace_topic'].includes(request.action)) throw new Error('invalid_request');
  var lastRow = Math.max(2, sheet.getLastRow());
  if (lastRow > 2000) throw new Error('schema_mismatch');
  var existing = lastRow > 2 ? sheet.getRange(3, 1, lastRow - 2, 6).getValues() : [];
  if (request.action === 'read_context') {
    var rows = existing.map(function(row, index) {
      var date = vtopicDateKey_(row[0]);
      if (!date) return null;
      var time = Object.prototype.toString.call(row[1]) === '[object Date]'
        ? Utilities.formatDate(row[1], 'Europe/Moscow', 'HH:mm') : String(row[1] || '').trim();
      return { rowNumber: index + 3, date: '20' + date.slice(6, 8) + '-' + date.slice(3, 5) + '-' + date.slice(0, 2), time: time, place: String(row[2] || ''), topic: String(row[3] || ''), note: String(row[4] == null ? '' : row[4]) };
    }).filter(function(row) { return row !== null; });
    return { ok: true, action: request.action, rows: rows };
  }
  if (request.action === 'replace_topic') {
    var key = vtopicDateKey_(request.date);
    var oldTopic = vtopicText_(request.expectedOldTopic, 1000, false);
    var topic = vtopicTopic_(request.topic);
    if (!key) throw new Error('invalid_request');
    var matches = existing.map(function(row, index) { return { row: row, index: index }; }).filter(function(item) { return vtopicDateKey_(item.row[0]) === key; });
    if (matches.length !== 1 || String(matches[0].row[3]) !== oldTopic) throw new Error('conflict');
    var target = matches[0].index + 3;
    sheet.getRange(target, 4).setValue(topic);
    return { ok: true, action: request.action, row: target, date: key, topic: topic };
  }
  if (!Array.isArray(request.rows) || request.rows.length < 1 || request.rows.length > 24) throw new Error('invalid_request');
  var dates = {};
  var rows = request.rows.map(function(item) {
    var date = item && vtopicDateKey_(item.date);
    if (!date || dates[date]) throw new Error('invalid_request');
    dates[date] = true;
    var time = vtopicText_(item.time, 5, false).replace('-', ':');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('invalid_request');
    return [date, time, vtopicText_(item.place, 1000, true), vtopicTopic_(item.topic), vtopicNote_(item.note === undefined ? '' : item.note), ''];
  });
  // A formula evaluating to '' is still user data, not an available cell.
  var formulas = lastRow > 2 ? sheet.getRange(3, 1, lastRow - 2, 6).getFormulas() : [];
  var written = [], skipped = [];
  rows.forEach(function(row) {
    if (existing.some(function(value) { return vtopicDateKey_(value[0]) === row[0]; })) { skipped.push(row[0]); return; }
    var freeIndex = existing.findIndex(function(value, index) {
      return value.every(function(cell) { return cell === '' || cell === null; }) &&
        (!formulas[index] || formulas[index].every(function(formula) { return formula === ''; }));
    });
    if (freeIndex < 0) freeIndex = existing.length;
    var rowNumber = freeIndex + 3;
    if (rowNumber > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), rowNumber - sheet.getMaxRows());
    sheet.getRange(rowNumber, 1, 1, 6).setValues([row]);
    existing[freeIndex] = row;
    formulas[freeIndex] = ['', '', '', '', '', ''];
    written.push({ date: row[0], row: rowNumber });
  });
  return { ok: true, action: request.action, written: written, skipped: skipped };
}

