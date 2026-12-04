(function () {
  const SPREADSHEET = 'https://sheets.googleapis.com/v4/spreadsheets/1P7n9C6i0nq-MM285R2Pwhi7Fc7yAvP21dxjkHC-U5Ys';
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const METADATA_KEY = 'bms_warehouse_service';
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

  async function send(row, { clientId, email, serviceDetails }) {
    const [token, details] = await Promise.all([authorize(clientId, email), serviceDetails()]);
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    const metadataValue = String(row.eventServiceId);
    // Уникальный идентификатор Google Sheets защищает от дублей даже при повторе запроса другим сотрудником.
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
    const requests = [
      { appendCells: { sheetId: 0, rows: [{ values }], fields: 'userEnteredValue,userEnteredFormat.numberFormat' } },
      { createDeveloperMetadata: { developerMetadata: {
        metadataId, metadataKey: METADATA_KEY, metadataValue, location: { spreadsheet: true }, visibility: 'DOCUMENT',
      } } },
    ];
    const result = await fetch(SPREADSHEET + ':batchUpdate', {
      method: 'POST', headers, body: JSON.stringify({ requests }), signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (result?.ok) return { alreadySent: false };
    if (!result || result.status === 400 || result.status === 409 || result.status >= 500) {
      const marker = await fetch(`${SPREADSHEET}/developerMetadata/${metadataId}`, { headers, signal: AbortSignal.timeout(5_000) })
        .then(response => response.ok ? response.json() : null).catch(() => null);
      if (marker?.metadataKey === METADATA_KEY && marker.metadataValue === metadataValue) return { alreadySent: true };
    }
    if (result?.status === 401) {
      credentials = null;
      throw new Error('Срок доступа к Google Таблицам истёк. Нажмите кнопку ещё раз.');
    }
    if (result?.status === 403) {
      const { error } = await result.json().catch(() => ({}));
      if (error?.details?.some(item => item.reason === 'SERVICE_DISABLED')) throw new Error('Для BMS Web нужно включить Google Sheets API в Google Cloud.');
      throw new Error('Этот Google-аккаунт не может редактировать складскую таблицу.');
    }
    throw new Error('Google Таблицы не подтвердили отправку. Попробуйте снова.');
  }

  window.Warehouse = { send, clear: () => { credentials = null; } };
})();
