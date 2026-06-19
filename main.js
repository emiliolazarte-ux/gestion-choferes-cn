const { app, BrowserWindow, ipcMain, shell, session, dialog } = require('electron');
const path = require('path');
const Store = require('electron-store');
const { google } = require('googleapis');
const http = require('http');
const url = require('url');
const { autoUpdater } = require('electron-updater');

const store = new Store();

const credentials = require('./credentials.json');
const CLIENT_ID = credentials.client_id;
const CLIENT_SECRET = credentials.client_secret;
const REDIRECT_URI = 'http://localhost:3456';
const SHEET_ID = '13FNQzl6JKNQ-TfAlZO-2wuIFrvpEffZc0UnopMklSyo';
const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email'
];

let mainWindow;
let oauth2Client;

function createOAuth2Client() {
  return new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1920,
    height: 1080,
    minWidth: 1280,
    minHeight: 720,
    title: 'Gestión Choferes — Campo Noble S.A.',
    backgroundColor: '#0F172A',
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow.loadFile('index.html');
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.setMenuBarVisibility(false);
}

function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    console.log('Buscando actualizaciones...');
  });

  autoUpdater.on('update-available', (info) => {
    console.log('Actualización disponible:', info.version);
  });

  autoUpdater.on('update-not-available', () => {
    console.log('La app está actualizada.');
  });

  autoUpdater.on('error', (err) => {
    console.error('Error al buscar actualizaciones:', err);
  });

  autoUpdater.on('download-progress', (progress) => {
    if (mainWindow) {
      mainWindow.setProgressBar(progress.percent / 100);
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    if (mainWindow) mainWindow.setProgressBar(-1);
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Actualización lista',
      message: `Hay una nueva versión disponible (${info.version}).`,
      detail: 'La aplicación se va a reiniciar para instalar la actualización.',
      buttons: ['Actualizar ahora', 'Más tarde']
    }).then((result) => {
      if (result.response === 0) {
        autoUpdater.quitAndInstall();
      }
    });
  });

  // Chequear al iniciar
  autoUpdater.checkForUpdates();
  // Chequear cada 2 horas mientras la app está abierta
  setInterval(() => { autoUpdater.checkForUpdates(); }, 2 * 60 * 60 * 1000);
}

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdater();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ─── AUTH ────────────────────────────────────────────────────
ipcMain.handle('auth:check', async () => {
  const tokens = store.get('tokens');
  if (!tokens) return { authenticated: false };
  try {
    oauth2Client = createOAuth2Client();
    oauth2Client.setCredentials(tokens);
    // Refresh if needed
    if (tokens.expiry_date && tokens.expiry_date < Date.now()) {
      const { credentials } = await oauth2Client.refreshAccessToken();
      store.set('tokens', credentials);
      oauth2Client.setCredentials(credentials);
    }
    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const { data } = await oauth2.userinfo.get();
    return { authenticated: true, user: data };
  } catch (e) {
    store.delete('tokens');
    return { authenticated: false };
  }
});

ipcMain.handle('auth:login', async () => {
  oauth2Client = createOAuth2Client();
  const authUrl = oauth2Client.generateAuthUrl({ access_type: 'offline', scope: SCOPES, prompt: 'consent' });

  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const qs = new url.URL(req.url, REDIRECT_URI).searchParams;
      const code = qs.get('code');
      res.end('<html><body style="background:#0F172A;color:#4ADE80;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><h2>✅ Autenticación exitosa. Podés cerrar esta pestaña.</h2></body></html>');
      server.close();
      if (code) {
        try {
          const { tokens } = await oauth2Client.getToken(code);
          store.set('tokens', tokens);
          oauth2Client.setCredentials(tokens);
          const oauth2svc = google.oauth2({ version: 'v2', auth: oauth2Client });
          const { data } = await oauth2svc.userinfo.get();
          resolve({ success: true, user: data });
        } catch (e) {
          resolve({ success: false, error: e.message });
        }
      }
    });
    server.listen(3456, () => { shell.openExternal(authUrl); });
  });
});

ipcMain.handle('auth:logout', () => {
  store.delete('tokens');
  oauth2Client = null;
  return { success: true };
});

// ─── SHEETS ──────────────────────────────────────────────────
function getSheets() { return google.sheets({ version: 'v4', auth: oauth2Client }); }

const COLS_FIJAS = ['_rowid','bloqueado','id','transportista','cuil','cod','chofer','Cuit chofer','chasis','acoplado','comodato','cedulas','constancia'];
const COLS_FECHA_DEFAULT = ['Carnet','vtvChasis','vtvAcop','segCarga','segChasis','segAcop','segAcc Pers','nomina','acuse'];
const COLS_TEXTO_DEFAULT = ['Nomina empleado','931','vep','acus'];

function parseFechaStr(s) {
  if (!s || String(s).trim() === '') return '';
  s = String(s).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) {
    const [,p1,p2,p3] = m.map(Number);
    const y = p3 < 100 ? 2000+p3 : p3;
    const pad = n => String(n).padStart(2,'0');
    if (p1 > 12) return `${y}-${pad(p2)}-${pad(p1)}`;
    return `${y}-${pad(p1)}-${pad(p2)}`;
  }
  return s;
}

async function getConfig() {
  const sheets = getSheets();
  try {
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: 'Configuracion!A:B' });
    const cfg = {};
    (r.data.values || []).slice(1).forEach(row => { if (row[0]) cfg[String(row[0]).trim()] = row[1] || ''; });
    return cfg;
  } catch(e) { return {}; }
}

async function getChoferesHoja(nombreHoja) {
  const sheets = getSheets();
  const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${nombreHoja}!A:ZZ` });
  const rows = r.data.values || [];
  if (rows.length < 2) return { choferes: [], fechaCols: [], textoCols: [] };
  const headers = rows[0].map(h => String(h).trim());
  const cfg = await getConfig();
  const extraCols = headers.filter(h => h && !COLS_FIJAS.includes(h));
  const fechaCols = [], textoCols = [];
  extraCols.forEach(h => {
    const tipo = cfg[`colTipo:${h}`];
    if (tipo === 'fecha') fechaCols.push(h);
    else if (tipo === 'texto') textoCols.push(h);
    else if (COLS_TEXTO_DEFAULT.includes(h)) textoCols.push(h);
    else if (COLS_FECHA_DEFAULT.includes(h)) fechaCols.push(h);
    else fechaCols.push(h);
  });
  const choferes = rows.slice(1).map(row => {
    const obj = {};
    headers.forEach((h, i) => {
      if (!h) return;
      let v = row[i] !== undefined ? String(row[i]).trim() : '';
      if (fechaCols.includes(h) && v) v = parseFechaStr(v) || v;
      obj[h] = v;
    });
    return obj;
  }).filter(r => r['chofer'] || r['transportista']);
  return { choferes, fechaCols, textoCols };
}

ipcMain.handle('sheets:getData', async () => {
  try {
    const hojas = ['PerezMillan','LaVioleta','Cosechar','Transol','SantaLucia'];
    const results = await Promise.all(hojas.map(h => getChoferesHoja(h).catch(() => ({ choferes: [], fechaCols: [], textoCols: [] }))));
    const cfg = await getConfig();
    return {
      PerezMillan: results[0].choferes, LaVioleta: results[1].choferes,
      Cosechar: results[2].choferes, Transol: results[3].choferes,
      SantaLucia: results[4].choferes,
      fechaColsA: results[0].fechaCols, fechaColsB: results[1].fechaCols,
      fechaColsC: results[2].fechaCols, fechaColsD: results[3].fechaCols,
      fechaColsE: results[4].fechaCols,
      textoColsA: results[0].textoCols, textoColsB: results[1].textoCols,
      textoColsC: results[2].textoCols, textoColsD: results[3].textoCols,
      textoColsE: results[4].textoCols,
      config: cfg, ok: true
    };
  } catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('sheets:editCell', async (_, { hoja, rowid, campo, valor }) => {
  try {
    const sheets = getSheets();
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${hoja}!A:ZZ` });
    const rows = r.data.values || [];
    const headers = rows[0].map(h => String(h).trim());
    const ridCol = headers.indexOf('_rowid');
    const colIdx = headers.indexOf(campo);
    if (colIdx === -1) return { ok: false, error: 'Columna no encontrada' };
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][ridCol] || '') === String(rowid)) {
        const colLetter = String.fromCharCode(65 + colIdx);
        await sheets.spreadsheets.values.update({
          spreadsheetId: SHEET_ID,
          range: `${hoja}!${colLetter}${i+1}`,
          valueInputOption: 'RAW',
          requestBody: { values: [[valor]] }
        });
        return { ok: true };
      }
    }
    return { ok: false, error: 'Fila no encontrada' };
  } catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('sheets:upsert', async (_, { hoja, datos }) => {
  try {
    const sheets = getSheets();
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${hoja}!A:ZZ` });
    const rows = r.data.values || [];
    const headers = rows[0].map(h => String(h).trim());
    const ridCol = headers.indexOf('_rowid');
    const rowData = headers.map(h => datos[h] !== undefined ? datos[h] : '');
    const choferCol = headers.indexOf('chofer');
  const chasisCol = headers.indexOf('chasis');
  // Match by _rowid OR by chofer+chasis if _rowid is empty
  const rowMatch = (row) => {
    // Match by _rowid
    if (datos['_rowid'] && String(row[ridCol]||'') === String(datos['_rowid'])) return true;
    // Match by composite key (chofer__chasis stored in _compositeKey)
    if (datos['_compositeKey'] && choferCol>=0 && chasisCol>=0) {
      const [ckChofer, ckChasis] = String(datos['_compositeKey']).split('__');
      if (String(row[choferCol]||'').trim() === ckChofer.trim() &&
          String(row[chasisCol]||'').trim() === ckChasis.trim()) return true;
    }
    // Match by chofer+chasis for truly new rows check
    if (!datos['_rowid'] && !datos['_compositeKey'] && choferCol>=0 && chasisCol>=0 &&
        String(row[choferCol]||'').trim() === String(datos['chofer']||'').trim() &&
        String(row[chasisCol]||'').trim() === String(datos['chasis']||'').trim()) return true;
    return false;
  };
  if (datos['_rowid'] || datos['_compositeKey'] || (datos['chofer'] && datos['chasis'])) {
      for (let i = 1; i < rows.length; i++) {
        if (rowMatch(rows[i])) {
          await sheets.spreadsheets.values.update({
            spreadsheetId: SHEET_ID, range: `${hoja}!A${i+1}`,
            valueInputOption: 'RAW', requestBody: { values: [rowData] }
          });
          return { ok: true, accion: 'actualizado' };
        }
      }
    }
    rowData[ridCol] = Date.now();
    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID, range: `${hoja}!A1`,
      valueInputOption: 'RAW', requestBody: { values: [rowData] }
    });
    return { ok: true, accion: 'creado', _rowid: rowData[ridCol] };
  } catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('sheets:eliminar', async (_, { hoja, rowid }) => {
  try {
    const sheets = getSheets();
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${hoja}!A:A` });
    const rows = r.data.values || [];
    // Get sheet id
    const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
    const sheet = meta.data.sheets.find(s => s.properties.title === hoja);
    if (!sheet) return { ok: false };
    const sheetId = sheet.properties.sheetId;
    // Find row with rowid - need full data
    const full = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${hoja}!A:ZZ` });
    const allRows = full.data.values || [];
    const headers = allRows[0].map(h => String(h).trim());
    const ridCol = headers.indexOf('_rowid');
    const chfrCol = headers.indexOf('chofer');
    const chssCol = headers.indexOf('chasis');
    for (let i = 1; i < allRows.length; i++) {
      const matchById2 = String(allRows[i][ridCol] || '') === String(rowid);
      const compKey2 = chfrCol>=0&&chssCol>=0 ? (String(allRows[i][chfrCol]||'').trim()+'__'+String(allRows[i][chssCol]||'').trim()) : '';
      const matchByComp2 = !allRows[i][ridCol] && compKey2 === String(rowid);
      if (matchById2 || matchByComp2) {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId: SHEET_ID,
          requestBody: { requests: [{ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: i, endIndex: i+1 } } }] }
        });
        return { ok: true };
      }
    }
    return { ok: false };
  } catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('sheets:bloquear', async (_, { hoja, rowid, bloqueado }) => {
  try {
    const sheets = getSheets();
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${hoja}!A:ZZ` });
    const rows = r.data.values || [];
    const headers = rows[0].map(h => String(h).trim());
    const ridCol = headers.indexOf('_rowid');
    const bloqCol = headers.indexOf('bloqueado');
    const chfrCol = headers.indexOf('chofer');
    const chssCol = headers.indexOf('chasis');
    for (let i = 1; i < rows.length; i++) {
      const matchById = String(rows[i][ridCol] || '') === String(rowid);
      const compKey = chfrCol>=0&&chssCol>=0 ? (String(rows[i][chfrCol]||'').trim()+'__'+String(rows[i][chssCol]||'').trim()) : '';
      const matchByComp = !rows[i][ridCol] && compKey === String(rowid);
      if (matchById || matchByComp) {
        const col = String.fromCharCode(65 + bloqCol);
        await sheets.spreadsheets.values.update({
          spreadsheetId: SHEET_ID, range: `${hoja}!${col}${i+1}`,
          valueInputOption: 'USER_ENTERED', requestBody: { values: [[bloqueado ? 'SI' : '']] }
        });
        return { ok: true };
      }
    }
    return { ok: false };
  } catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('sheets:agregarColumna', async (_, { hoja, nombre, tipo }) => {
  try {
    const sheets = getSheets();
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${hoja}!1:1` });
    const headers = (r.data.values || [[]])[0].map(h => String(h).trim());
    if (headers.includes(nombre)) return { ok: false, error: 'Ya existe' };
    const bloqIdx = headers.indexOf('bloqueado');
    const insertAt = bloqIdx !== -1 ? bloqIdx : headers.length;
    // Insert column
    const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
    const sheet = meta.data.sheets.find(s => s.properties.title === hoja);
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: { requests: [{ insertDimension: { range: { sheetId: sheet.properties.sheetId, dimension: 'COLUMNS', startIndex: insertAt, endIndex: insertAt+1 }, inheritFromBefore: false } }] }
    });
    const col = String.fromCharCode(65 + insertAt);
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: `${hoja}!${col}1`,
      valueInputOption: 'USER_ENTERED', requestBody: { values: [[nombre]] }
    });
    // Save config
    const cfgSheets = getSheets();
    await cfgSheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID, range: 'Configuracion!A:B',
      valueInputOption: 'USER_ENTERED', requestBody: { values: [[`colTipo:${nombre}`, tipo || 'fecha']] }
    });
    return { ok: true };
  } catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('sheets:saveConfig', async (_, { datos }) => {
  try {
    const sheets = getSheets();
    const r = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: 'Configuracion!A:B' });
    const rows = r.data.values || [];
    for (const [key, val] of Object.entries(datos)) {
      let found = false;
      for (let i = 1; i < rows.length; i++) {
        if (String(rows[i][0] || '').trim() === key) {
          await sheets.spreadsheets.values.update({
            spreadsheetId: SHEET_ID, range: `Configuracion!B${i+1}`,
            valueInputOption: 'USER_ENTERED', requestBody: { values: [[val]] }
          });
          found = true; break;
        }
      }
      if (!found) {
        await sheets.spreadsheets.values.append({
          spreadsheetId: SHEET_ID, range: 'Configuracion!A:B',
          valueInputOption: 'USER_ENTERED', requestBody: { values: [[key, val]] }
        });
      }
    }
    return { ok: true };
  } catch(e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('app:openExternal', (_, url) => { shell.openExternal(url); });
