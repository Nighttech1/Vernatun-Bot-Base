// Canonical complete bound Apps Script release. Preserve Script Properties and the existing Web App deployment URL.

function doGet(e) {
  const sheet = SpreadsheetApp.openById('1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls').getSheetByName('Темы встреч');
  // Считываем значения как текст
  const values = sheet.getDataRange().getDisplayValues();
  
  let targetEvent = null;

  // Данные начинаются с 3-й строки (индекс 2 в массиве)
  for (let i = 2; i < values.length; i++) {
    const row = values[i];
    const date = row[0];        // Колонка A (Дата)
    const time = row[1];        // Колонка B (Время)
    const place = row[2];       // Колонка C (Место)
    const topic = row[3];       // Колонка D (Тема)
    const note = row[4];        // Колонка E (Примечание)
    const status = row[5];      // Колонка F (Статус)

    // Проверяем, что колонка Статус не пустая
    if (status && status.toString().trim() !== "") {
      targetEvent = {
        row_index: i + 1,
        date: date,
        time: time,
        place: place,
        topic: topic,
        note: note,
        status: status
      };
      break; // Берем первую найденную подходящую строку
    }
  }

  const response = {
    found: targetEvent !== null,
    event: targetEvent
  };

  return ContentService
    .createTextOutput(JSON.stringify(response))
    .setMimeType(ContentService.MimeType.JSON);
}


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



/** Installed beside topics-writer.gs; invoked only inside its HMAC+ScriptLock scope. */
var VEVENTS_SPREADSHEET_ID = '1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls';
var VEVENTS_TAB_ID = 711315998;
var VEVENTS_HEADERS = ['Дата', 'Время', 'Тип мероприятия', 'Описание', 'Название', 'Место', 'Ссылка', 'Статус', 'Изображение', '_ID'];
var VEVENTS_FIELDS = ['date', 'startTime', 'endTime', 'kind', 'description', 'title', 'location', 'url', 'status', 'image'];
var VEVENTS_FIELDS_COLUMN = { date: 0, startTime: 1, endTime: 1, kind: 2, description: 3, title: 4, location: 5, url: 6, status: 7, image: 8 };

function veventsDigest_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(value), Utilities.Charset.UTF_8).map(function(b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function veventsKeys_(object, allowed) {
  if (!object || typeof object !== 'object' || Array.isArray(object) || Object.keys(object).some(function(key) { return allowed.indexOf(key) < 0; })) throw new Error('invalid_request');
}

function veventsDate_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) return Utilities.formatDate(value, 'Europe/Moscow', 'yyyy-MM-dd');
  var s = String(value == null ? '' : value).trim();
  if (!s) return '';
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) { var d = s.match(/^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/); if (d) m = ['', d[3].length === 2 ? '20' + d[3] : d[3], d[2], d[1]]; }
  if (!m) return '';
  var date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.getUTCFullYear() === Number(m[1]) && date.getUTCMonth() === Number(m[2]) - 1 && date.getUTCDate() === Number(m[3]) ? m[1] + '-' + m[2] + '-' + m[3] : '';
}

function veventsTime_(value) {
  var s = Object.prototype.toString.call(value) === '[object Date]' ? Utilities.formatDate(value, 'Europe/Moscow', 'HH:mm') : String(value == null ? '' : value).trim();
  var match = s.match(/^([01]?\d|2[0-3])[:.]([0-5]\d)(?:\s*[—–-]\s*([01]?\d|2[0-3])[:.]([0-5]\d))?$/);
  return match ? { startTime: ('0' + match[1]).slice(-2) + ':' + match[2], endTime: match[3] ? ('0' + match[3]).slice(-2) + ':' + match[4] : '' } : { startTime: '', endTime: '' };
}

function veventsKind_(value) {
  var raw = String(value == null ? '' : value).trim(), s = raw.toLowerCase();
  if (/^(talk|разговорный(?: клуб)?|армянский разговорный клуб|разговорная встреча)$/.test(s)) return 'talk';
  if (/^(dance|танцы|танцевальная встреча)$/.test(s)) return 'dance';
  if (/^(volleyball|волейбол)$/.test(s)) return 'volleyball';
  if (/^(tablegames|настолки|настольные игры)$/.test(s)) return 'tablegames';
  return raw;
}

function veventsEvent_(row) {
  var time = veventsTime_(row[1]);
  var event = { id: String(row[9] || '').trim(), date: veventsDate_(row[0]), startTime: time.startTime,
    kind: veventsKind_(row[2]), description: String(row[3] == null ? '' : row[3]), title: String(row[4] == null ? '' : row[4]),
    location: String(row[5] == null ? '' : row[5]), url: String(row[6] == null ? '' : row[6]), status: String(row[7] == null ? '' : row[7]),
    image: String(row[8] == null ? '' : row[8]), timezone: 'Europe/Moscow' };
  if (time.endTime) event.endTime = time.endTime;
  return event;
}

function veventsSnapshot_(sheet) {
  if (!sheet || sheet.getName() !== 'Расписание' || sheet.getSheetId() !== VEVENTS_TAB_ID || sheet.getLastRow() > 2000 || sheet.getLastColumn() > 40) throw new Error('schema_mismatch');
  var width = Math.max(10, sheet.getLastColumn());
  var headers = sheet.getRange(2, 1, 1, width).getDisplayValues()[0];
  if (headers.slice(0, 10).join('|') !== VEVENTS_HEADERS.join('|')) throw new Error('schema_mismatch');
  var count = Math.max(0, sheet.getLastRow() - 2), values = [], formulas = [];
  if (count) { values = sheet.getRange(3, 1, count, width).getValues(); formulas = sheet.getRange(3, 1, count, width).getFormulas(); }
  var events = [], byId = {}, seen = {};
  values.forEach(function(row, index) {
    if (row.slice(0, 10).every(function(cell) { return cell === '' || cell === null; })) return;
    var event = veventsEvent_(row);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(event.id) || seen[event.id] || formulas[index][9]) throw new Error('schema_mismatch');
    seen[event.id] = true;
    byId[event.id] = { event: event, index: index, rowNumber: index + 3 };
    events.push(event);
  });
  var serial = values.map(function(row) { return row.map(function(cell) { return Object.prototype.toString.call(cell) === '[object Date]' ? { dateValue: cell.toISOString() } : cell; }); });
  return { events: events, byId: byId, values: values, formulas: formulas, width: width, revision: veventsDigest_({ headers: headers, values: serial, formulas: formulas }) };
}

function veventsText_(value, max) {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || /^[\s\uFEFF]*[=+@-]/.test(value)) throw new Error('invalid_request');
  return value;
}

function veventsValidateEvent_(event, complete) {
  veventsKeys_(event, ['id', 'date', 'startTime', 'endTime', 'kind', 'description', 'title', 'location', 'url', 'status', 'image', 'timezone']);
  if (typeof event.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(event.id) || event.timezone !== 'Europe/Moscow') throw new Error('invalid_request');
  if (event.date !== '' && veventsDate_(event.date) !== event.date) throw new Error('invalid_request');
  if (typeof event.date !== 'string' || typeof event.startTime !== 'string' || (event.startTime !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(event.startTime))) throw new Error('invalid_request');
  if (event.endTime !== undefined && event.endTime !== '' && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(event.endTime) || !event.startTime || event.endTime < event.startTime)) throw new Error('invalid_request');
  veventsText_(event.kind, 80); veventsText_(event.title, 160); veventsText_(event.description, 2000); veventsText_(event.location, 500);
  [event.url, event.image].forEach(function(url) { veventsText_(url, 1500); if (url && !/^https:\/\/[^\s/@]+(?:\.[^\s/@]+)+(?:[/:?#][^\s]*)?$/.test(url)) throw new Error('invalid_request'); });
  if (['', 'Черновик', 'Опубликовано', 'Отменено'].indexOf(event.status) < 0) throw new Error('invalid_request');
  if ((complete || event.status === 'Опубликовано') && (!event.date || !event.startTime || !event.title.trim() || !event.kind.trim())) throw new Error('invalid_request');
}

function veventsCell_(event, column) {
  if (column === 0) return event.date;
  if (column === 1) return event.startTime + (event.endTime ? '–' + event.endTime : '');
  return [null, null, event.kind, event.description, event.title, event.location, event.url, event.status, event.image, event.id][column];
}

function veventsPersistent_(operationId, payloadHash, result) {
  var props = PropertiesService.getScriptProperties(), key = 'VEVENTS_OP_' + operationId;
  if (result === undefined) { var raw = props.getProperty(key); if (!raw) return null; var stored = JSON.parse(raw); if (stored.payloadHash !== payloadHash) throw new Error('conflict'); return stored.result; }
  props.setProperty(key, JSON.stringify({ payloadHash: payloadHash, result: result, at: Date.now() }));
  var keys = props.getKeys().filter(function(name) { return name.indexOf('VEVENTS_OP_') === 0; });
  var records = keys.map(function(name) { try { return { key: name, at: JSON.parse(props.getProperty(name)).at || 0 }; } catch (_) { return { key: name, at: 0 }; } }).sort(function(a, b) { return b.at - a.at; });
  records.slice(50).forEach(function(record) { props.deleteProperty(record.key); });
}

/** The caller holds ScriptLock and has authenticated the envelope. No operation accepts tab/range parameters. */
function veventsRoute_(request) {
  veventsKeys_(request, request && request.action === 'events_read' ? ['action'] : ['action', 'operationId', 'baseRevision', 'operations']);
  if (request.action !== 'events_read' && request.action !== 'events_apply') throw new Error('invalid_request');
  var sheet = SpreadsheetApp.openById(VEVENTS_SPREADSHEET_ID).getSheetById(VEVENTS_TAB_ID);
  var snapshot = veventsSnapshot_(sheet);
  if (request.action === 'events_read') return { ok: true, action: 'events_read', revision: snapshot.revision, events: snapshot.events };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.operationId || '') || !/^[a-f0-9]{64}$/.test(request.baseRevision || '') || !Array.isArray(request.operations) || request.operations.length < 1 || request.operations.length > 10) throw new Error('invalid_request');
  var payloadHash = veventsDigest_(request), replay = veventsPersistent_(request.operationId, payloadHash);
  if (replay) return replay;
  if (request.baseRevision !== snapshot.revision) throw new Error('conflict');
  var used = {}, changes = [], affectedIds = [], reserved = {};
  request.operations.forEach(function(operation) {
    if (!operation || ['add', 'update', 'cancel'].indexOf(operation.action) < 0) throw new Error('invalid_request');
    var event, index, columns;
    if (operation.action === 'add') {
      veventsKeys_(operation, ['action', 'event']);
      event = JSON.parse(JSON.stringify(operation.event || {}));
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.id || '') || snapshot.byId[event.id]) throw new Error('conflict');
      veventsValidateEvent_(event, true);
      index = snapshot.values.findIndex(function(row, ix) { return !reserved[ix] && row.every(function(cell) { return cell === '' || cell === null; }) && snapshot.formulas[ix].every(function(formula) { return formula === ''; }); });
      if (index < 0) index = snapshot.values.length + Object.keys(reserved).filter(function(key) { return Number(key) >= snapshot.values.length; }).length;
      reserved[index] = true;
      columns = [0,1,2,3,4,5,6,7,8,9];
    } else {
      veventsKeys_(operation, operation.action === 'update' ? ['action', 'id', 'changes'] : ['action', 'id']);
      if (typeof operation.id !== 'string' || !snapshot.byId[operation.id]) throw new Error('conflict');
      var existing = snapshot.byId[operation.id]; index = existing.index; event = JSON.parse(JSON.stringify(existing.event));
      if (operation.action === 'cancel') { event.status = 'Отменено'; columns = [7]; veventsValidateEvent_(event, false); }
      else {
        veventsKeys_(operation.changes, VEVENTS_FIELDS);
        if (!Object.keys(operation.changes).length) throw new Error('invalid_request');
        Object.keys(operation.changes).forEach(function(field) { event[field] = operation.changes[field]; });
        veventsValidateEvent_(event, true);
        columns = Object.keys(operation.changes).map(function(field) { return VEVENTS_FIELDS_COLUMN[field]; }).filter(function(column, ix, all) { return all.indexOf(column) === ix; });
      }
    }
    if (used[event.id]) throw new Error('invalid_request'); used[event.id] = true; affectedIds.push(event.id);
    columns.forEach(function(column) {
      if (snapshot.formulas[index] && snapshot.formulas[index][column]) throw new Error('conflict');
      changes.push({ row: index + 3, column: column + 1, value: veventsCell_(event, column), oldValue: snapshot.values[index] ? snapshot.values[index][column] : '' });
    });
  });
  var applied = [], result;
  try {
    changes.forEach(function(change) {
      if (change.row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), change.row - sheet.getMaxRows());
      applied.push(change);
      sheet.getRange(change.row, change.column).setValue(change.value);
    });
    SpreadsheetApp.flush();
    var after = veventsSnapshot_(sheet);
    if (changes.some(function(change) {
      var value = sheet.getRange(change.row, change.column).getValue();
      if (change.column === 1) return veventsDate_(value) !== change.value;
      if (change.column === 2) { var time = veventsTime_(value); return time.startTime + (time.endTime ? '–' + time.endTime : '') !== change.value; }
      return String(value == null ? '' : value) !== String(change.value);
    })) throw new Error('readback_failed');
    result = { ok: true, action: 'events_apply', operationId: request.operationId, revision: after.revision, affectedIds: affectedIds };
    veventsPersistent_(request.operationId, payloadHash, result);
    return result;
  } catch (error) {
    var restored = true;
    applied.reverse().forEach(function(change) { try { sheet.getRange(change.row, change.column).setValue(change.oldValue); } catch (_) { restored = false; } });
    try { SpreadsheetApp.flush(); } catch (_) { restored = false; }
    try { PropertiesService.getScriptProperties().deleteProperty('VEVENTS_OP_' + request.operationId); } catch (_) { restored = false; }
    throw new Error(restored ? 'write_failed_restored' : 'write_uncertain');
  }
}
