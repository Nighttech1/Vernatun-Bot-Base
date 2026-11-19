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
