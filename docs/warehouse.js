(function () {
  const SPREADSHEET = 'https://sheets.googleapis.com/v4/spreadsheets/1P7n9C6i0nq-MM285R2Pwhi7Fc7yAvP21dxjkHC-U5Ys';
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const METADATA_KEY = 'bms_warehouse_service';
  const SHEET_ID = 0;
  let credentials = null, pending = null;

  function authorize(clientId, email) {
    if (credentials?.email === email && credentials.expires > Date.now()) return Promise.resolve(credentials.token);
    if (pending) return pending;
    const oauth = window.google?.accounts?.oauth2;
    if (!oauth) return Promise.reject(new Error('Google ещё загружается. Попробуйте снова.'));
    pending = new Promise((resolve, reject) => {
      const client = oauth.initTokenClient({
        client_id: clientId,
        hint: email,
        scope: SCOPE,
        include_granted_scopes: false,
        callback: data => {
          if (!data.access_token || !data.scope?.split(' ').includes(SCOPE)) {
            reject(new Error('Для отправки разрешите доступ к Google Таблицам.'));
            return;
          }
          credentials = { email, token: data.access_token, expires: Date.now() + (Number(data.expires_in) - 30) * 1000 };
          resolve(credentials.token);
        },
        error_callback: () => reject(new Error('Окно Google закрыто или заблокировано браузером.')),
      });
      client.requestAccessToken({ prompt: '' });
    }).finally(() => { pending = null; });
    return pending;
  }

  function cells({ date, project, caption, address, producer, cameras }) {
    const day = new Date(date + 'T00:00:00Z');
    if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== date) throw new Error('В карточке нет корректной даты.');
    const values = Array.from({ length: 15 }, () => ({}));
    values[0] = {
      userEnteredValue: { numberValue: (+day - Date.UTC(1899, 11, 30)) / 86400000 },
      userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd.MM.yyyy' } },
    };
    for (const [column, text] of [[1, project], [2, caption], [3, address], [6, producer]]) {
      if (text) values[column] = { userEnteredValue: { stringValue: text } };
    }
    if (Number.isSafeInteger(cameras) && cameras >= 0) values[14] = { userEnteredValue: { numberValue: cameras } };
    return values;
  }

  async function googleError(response) {
    if (response?.status === 401) {
      credentials = null;
      throw new Error('Срок доступа к Google Таблицам истёк. Нажмите кнопку ещё раз.');
    }
    if (response?.status === 403) {
      const { error } = await response.json().catch(() => ({}));
      if (error?.details?.some(item => item.reason === 'SERVICE_DISABLED')) throw new Error('Для BMS Web нужно включить Google Sheets API в Google Cloud.');
      throw new Error('Этот Google-аккаунт не может редактировать складскую таблицу.');
    }
    throw new Error('Google Таблицы не подтвердили отправку. Попробуйте снова.');
  }

  function googleRequest(path, headers, body) {
    return fetch(SPREADSHEET + path, {
      method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
  }

  async function readState(headers, metadataId, serviceId) {
    const fields = 'developerMetadata,sheets(properties(gridProperties(rowCount),sheetId),developerMetadata,data(rowData(values(userEnteredValue)),rowMetadata(developerMetadata)))';
    const table = await googleRequest(':getByDataFilter?fields=' + encodeURIComponent(fields), headers, {
      dataFilters: [{ gridRange: { sheetId: SHEET_ID, startRowIndex: 0 } }],
    });
    if (!table?.ok) await googleError(table);
    const { sheets, developerMetadata } = await table.json();
    const sheet = sheets?.find(item => item.properties.sheetId === SHEET_ID);
    if (!sheet) throw new Error('Не найден лист складской таблицы.');
    const grid = sheet.data?.[0];
    const marker = [
      ...(developerMetadata || []), ...(sheet.developerMetadata || []),
      ...(grid?.rowMetadata || []).flatMap(info => info.developerMetadata || []),
    ].find(item => item.metadataId === metadataId);
    if (marker && (marker.metadataKey !== METADATA_KEY || marker.metadataValue.split('|')[0] !== serviceId)) {
      throw new Error('Не удалось проверить отметку об отправке на склад.');
    }
    return { rows: grid?.rowData || [], rowCount: sheet.properties.gridProperties.rowCount, marker };
  }

  function recordedRow({ rows, marker }, expected) {
    if (!marker) return -1;
    const range = marker.location?.dimensionRange;
    if (range?.sheetId === SHEET_ID) {
      const cells = rows[range.startIndex]?.values;
      return cells?.[0]?.userEnteredValue && cells?.[1]?.userEnteredValue ? range.startIndex : -1;
    }
    if (!marker.location?.spreadsheet) return -1;
    // У прежних записей отметка была общей. Сверяем данные, учитывая строки, отправленные до добавления колонки C.
    return rows.findIndex((row, i) => i >= 2 && expected.every(({ userEnteredValue }, col) => {
      if (!userEnteredValue) return true;
      const actual = row.values?.[col]?.userEnteredValue;
      if (col === 2 && !actual) return true;
      return actual?.stringValue === userEnteredValue.stringValue && actual?.numberValue === userEnteredValue.numberValue;
    }));
  }

  async function send(row, { clientId, email, serviceDetails }) {
    const [token, details] = await Promise.all([authorize(clientId, email), serviceDetails()]);
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    const serviceId = String(row.eventServiceId);
    const metadataId = 1_000_000_000 + 2 * Math.abs(row.eventServiceId) + Number(Boolean(row.planned));
    const project = details.project || row.project || row.league || row.title;
    const projectCode = /^([А-ЯЁA-Z]{2,10})(?:_\d{2,4})?$/u.exec(project)?.[1];
    const values = cells({
      date: row.date,
      project,
      caption: projectCode || row.league || project,
      address: row.address || row.city,
      producer: row.slots.prod.find(s => s.employee && s.status !== 'declined')?.employee.name,
      cameras: details.cameras ?? (row.slots.cam.length || null),
    });
    const state = await readState(headers, metadataId, serviceId);
    const existing = recordedRow(state, values);
    if (existing >= 0 && !state.marker.location?.spreadsheet) return { alreadySent: true };

    const requests = [];
    // Удаляем только прочитанную отметку. При одновременной отправке новая отметка имеет другое значение.
    if (state.marker) requests.push({ deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: {
      metadataId, metadataKey: METADATA_KEY, metadataValue: state.marker.metadataValue,
    } } } });
    const rowIndex = existing >= 0 ? existing : Math.max(2, state.rows.findLastIndex(r => r.values?.some(c => c.userEnteredValue)) + 1);
    const range = { sheetId: SHEET_ID, dimension: 'ROWS', startIndex: rowIndex, endIndex: rowIndex + 1 };
    if (existing < 0) {
      if (rowIndex >= state.rowCount) requests.push({ appendDimension: { sheetId: SHEET_ID, dimension: 'ROWS', length: 1 } });
      requests.push(
        { insertDimension: { range, inheritFromBefore: true } },
        { updateCells: { start: { sheetId: SHEET_ID, rowIndex, columnIndex: 0 }, rows: [{ values }], fields: 'userEnteredValue,userEnteredFormat.numberFormat' } },
      );
    }
    requests.push({ createDeveloperMetadata: { developerMetadata: {
      metadataId, metadataKey: METADATA_KEY, metadataValue: serviceId + '|' + crypto.randomUUID(),
      location: { dimensionRange: range }, visibility: 'DOCUMENT',
    } } });

    const result = await googleRequest(':batchUpdate', headers, { requests });
    if (result?.ok) return { alreadySent: existing >= 0 };
    if (!result || result.status === 400 || result.status === 409 || result.status >= 500) {
      const current = await readState(headers, metadataId, serviceId);
      if (recordedRow(current, values) >= 0) return { alreadySent: true };
    }
    await googleError(result);
  }

  window.Warehouse = { send, clear: () => { credentials = null; } };
})();
