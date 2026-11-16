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