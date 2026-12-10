const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_WISHES = 900;
const MAX_TEXT_LENGTH = 2000;
const NUMBER_HEADER = /^(номер|число|number|№)$/iu;

export function csvTemplate() {
  const rows = Array.from({ length: MAX_WISHES }, (_, index) => `${index + 1};`);
  return `\uFEFFНомер;Текст\r\n${rows.join('\r\n')}\r\n`;
}

function rowError(line, message) {
  return new Error(`Строка ${line}. ${message}`);
}

function unmarkedUtf16(bytes) {
  if (bytes.length % 2 !== 0) return null;
  let even = 0;
  let odd = 0;
  for (let index = 0; index < Math.min(bytes.length, 1024); index += 2) {
    if (bytes[index] === 0) even++;
    if (bytes[index + 1] === 0) odd++;
  }
  if (odd >= 2 && odd > even * 3) return 'utf-16le';
  if (even >= 2 && even > odd * 3) return 'utf-16be';
  return null;
}

function decodeFile(bytes) {
  let encoding;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) encoding = 'utf-8';
  else encoding = unmarkedUtf16(bytes);

  if (encoding) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      throw new Error('Не удалось прочитать кодировку файла. Сохраните таблицу в CSV UTF‑8 или TSV.');
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1251').decode(bytes);
  }
}

function detectDelimiter(source) {
  let fallback;
  let start = 0;
  while (start < source.length) {
    let end = source.indexOf('\n', start);
    if (end === -1) end = source.length;
    const line = source.slice(start, end).replace(/^ +/, '');
    const match = line.startsWith('"')
      ? /^"([^"]*)" *([;,\t])/.exec(line)
      : /^([^;,\t]*)([;,\t])/.exec(line);
    if (match) {
      const first = match[1].trim();
      const separator = match[2];
      if (NUMBER_HEADER.test(first) || /^\d+$/.test(first)) return separator;
      if (first) fallback ??= separator;
    }
    start = end + 1;
  }
  return fallback ?? ';';
}

function fieldSpace(character, delimiter) {
  return character === ' ' || (character === '\t' && delimiter !== '\t');
}

function* readRows(source, delimiter, firstLine) {
  let index = 0;
  let line = firstLine;
  while (index < source.length) {
    const rowLine = line;
    const fields = [];

    do {
      const start = index;
      while (fieldSpace(source[index], delimiter)) index++;
      let value;

      if (source[index] === '"') {
        const parts = [];
        index++;
        for (;;) {
          const close = source.indexOf('"', index);
          if (close === -1) throw rowError(rowLine, 'Закройте поле двойной кавычкой.');
          const part = source.slice(index, close);
          for (let newline = part.indexOf('\n'); newline !== -1; newline = part.indexOf('\n', newline + 1)) line++;
          parts.push(part);
          index = close + 1;
          if (source[index] !== '"') break;
          parts.push('"');
          index++;
        }
        value = parts.join('');
        while (fieldSpace(source[index], delimiter)) index++;
        if (index < source.length && source[index] !== delimiter && source[index] !== '\n') {
          throw rowError(rowLine, 'После закрывающей кавычки ожидается разделитель или конец строки.');
        }
      } else {
        while (index < source.length && source[index] !== delimiter && source[index] !== '\n') index++;
        value = source.slice(start, index);
        if (value.includes('"')) throw rowError(rowLine, 'Заключите поле в двойные кавычки и удвойте кавычки внутри.');
      }

      if (fields.length < 2) fields.push(value);
      else if (value.trim()) throw rowError(rowLine, 'Ожидаются два столбца. Текст с разделителем заключите в двойные кавычки.');
      if (source[index] !== delimiter) break;
      index++;
    } while (true);

    yield { fields, line: rowLine };
    index++;
    line++;
  }
}

function tooLong(text) {
  if (text.length <= MAX_TEXT_LENGTH) return false;
  return text.length > 2 * MAX_TEXT_LENGTH || Array.from(text).length > MAX_TEXT_LENGTH;
}

export async function readWishes(file) {
  if (!file || (!file.arrayBuffer && !file.text)) throw new Error('Выберите таблицу в формате CSV или TSV.');
  if (file.size > MAX_FILE_BYTES) throw new Error('Размер таблицы не должен превышать 8 МБ.');

  let source;
  if (file.arrayBuffer) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > MAX_FILE_BYTES) throw new Error('Размер таблицы не должен превышать 8 МБ.');
    source = decodeFile(bytes);
  } else {
    source = await file.text();
    if (new TextEncoder().encode(source).length > MAX_FILE_BYTES) throw new Error('Размер таблицы не должен превышать 8 МБ.');
  }
  if (source.includes('\0')) throw new Error('Сохраните таблицу в текстовом формате CSV или TSV.');
  source = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  let firstLine = 1;
  const lineEnd = source.indexOf('\n');
  const first = lineEnd === -1 ? source : source.slice(0, lineEnd);
  const hint = /^[ \t]*sep[ \t]*=/i.exec(first);
  let delimiter;
  if (hint) {
    const specification = first.slice(hint[0].length);
    delimiter = specification.trim();
    if (!delimiter && specification.includes('\t')) delimiter = '\t';
    if (delimiter !== ';' && delimiter !== ',' && delimiter !== '\t') {
      throw new Error('Используйте запятую, точку с запятой или табуляцию как разделитель.');
    }
    source = lineEnd === -1 ? '' : source.slice(lineEnd + 1);
    firstLine++;
  }

  const entries = [];
  const seen = new Set();
  let firstRecord = true;
  for (const { fields: [rawNumber = '', rawText = ''], line } of readRows(source, delimiter ?? detectDelimiter(source), firstLine)) {
    const numberText = rawNumber.trim();
    const text = rawText.trim();
    if (!numberText && !text) continue;
    if (firstRecord && NUMBER_HEADER.test(numberText)) {
      firstRecord = false;
      continue;
    }
    firstRecord = false;

    const number = Number(numberText);
    if (!/^\d+$/.test(numberText) || !Number.isInteger(number) || number < 1 || number > MAX_WISHES) {
      throw rowError(line, 'В первом столбце нужен целый номер от 1 до 900.');
    }
    if (!text) continue;
    if (seen.has(number)) throw rowError(line, `Номер ${number} встречается несколько раз.`);
    if (tooLong(text)) throw rowError(line, `Пожелание превышает ${MAX_TEXT_LENGTH} символов.`);
    if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) throw rowError(line, 'В пожелании есть непечатаемые символы.');
    seen.add(number);
    entries.push([number, text]);
  }
  if (!entries.length) throw new Error('В таблице нет пожеланий. Заполните второй столбец.');
  return entries;
}
