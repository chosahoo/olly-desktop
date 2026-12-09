/*
  올리 메신저 — 설치형 껍데기 (Windows·macOS).

  화면 자체는 웹(allywork.kr/messages)을 그대로 쓴다. 메신저 UI 를 여기
  또 만들면 웹·앱·데스크톱 세 벌이 서로 어긋난다 — 회사 메신저의 본체는
  '항상 켜져 있고, 안 읽은 수가 보이고, 알림이 오는 것'이고 그게 이 파일의
  일이다. 웹은 UA 의 'AllyDesktop' 을 보고 뼈대 없는 메신저 화면을 준다.

  로그인 세션은 Electron 프로필에 남아 다음 실행에도 유지된다.
*/

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  shell,
  ipcMain,
  nativeImage,
  Notification,
  screen,
  desktopCapturer,
  clipboard,
  ClipboardItem,
  powerMonitor,
  dialog,
} = require('electron');
const path = require('path');
const fs = require('fs');

/*
  창 위치·크기 기억 — 매번 화면 한가운데 960x720 으로 뜨면
  '내 자리' 를 잡아 둔 사람이 매일 다시 끌어야 한다.
*/
const statePath = () => path.join(app.getPath('userData'), 'window-state.json');
/*
  기억한 창 상태에 판 번호를 붙인다.

  0.1.1 의 기본 크기는 960x720 이었다. 그 판을 깐 PC 는 창을 한 번도 안
  만졌어도 그 크기가 기억돼 있다(옮기거나 닫을 때 저장하니까). 0.1.4 에서
  기본을 380x600 으로 줄였는데, 옛 기억이 남은 PC 에서는 새 판도 960x720 으로
  떴다 — 사장님 PC 가 그랬다(9/9). 옛 판이 남긴 기억은 버리고 새 기본으로 뜬다.
  사람이 새 판에서 다시 옮기거나 늘이면 그때부터 다시 기억한다.
*/
const STATE_VERSION = 2;

/*
  프로그램 설정 — 이 PC 의 것. 계정 설정(알림·대화·자리비움)은 웹이 서버에 둔다.
  지금은 '켤 때 창 숨기고 트레이로만' 하나.
*/
const prefsPath = () => path.join(app.getPath('userData'), 'prefs.json');
function loadPrefs() {
  try {
    return JSON.parse(fs.readFileSync(prefsPath(), 'utf8')) || {};
  } catch {
    return {};
  }
}
function savePrefs(patch) {
  const next = { ...loadPrefs(), ...patch };
  try {
    fs.writeFileSync(prefsPath(), JSON.stringify(next));
  } catch {
    /* 설정 저장 실패로 앱이 흔들리면 안 된다 */
  }
  return next;
}
function loadWindowState() {
  try {
    const state = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    if (!state || state.v !== STATE_VERSION) return null;
    return state;
  } catch {
    return null;
  }
}
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  try {
    fs.writeFileSync(statePath(), JSON.stringify({ ...win.getBounds(), v: STATE_VERSION }));
  } catch {
    /* 상태 저장 실패로 앱이 흔들리면 안 된다 */
  }
}

/*
  주소는 못 박는다.

  전에는 `process.env.ALLY_URL` 을 배포본에서도 그대로 따랐다. 개발할 때
  편하려고 둔 것인데, 그러면 이 PC 를 만질 수 있는 사람이 환경변수 하나로
  **'올리 메신저' 라고 적힌 창에 아무 사이트나 띄울 수 있다** — preload
  다리까지 딸려 간다. 개발 중(app.isPackaged 가 false)일 때만 따른다.
*/
const DEFAULT_URL = 'https://www.allywork.kr/messages';
const APP_URL = app.isPackaged ? DEFAULT_URL : process.env.ALLY_URL || DEFAULT_URL;

/*
  Microsoft Store 판인가 (2026-11-03).
  같은 코드를 두 모양으로 배포한다 — 깃허브 설치형(NSIS)과 스토어(MSIX).
  스토어 판은 세 가지를 윈도우에 맡긴다: 업데이트(스토어가 내려받아 갈아끼움),
  시작 시 자동 실행(매니페스트 startupTask — 설정 > 앱 > 시작 프로그램),
  코드 서명(스토어가 서명). 그래서 아래 세 자리에서 갈라진다.
*/
const STORE = process.windowsStore === true;
const APP_ORIGIN = new URL(APP_URL).origin;

/*
  메신저 창에서는 **메신저만** 연다 (9/10, 사장님 결정).

  전에는 우리 origin 이면 어디든 갔고, 게시판·결재 단추가 브라우저를 열었다.
  그 길이 곧 웹 로그인과 이어지는 길이다 — 메신저 창의 세션으로 회사 관리
  화면까지 닿을 수 있으면 매장 공용 PC 에서 위험하다. 그래서 메신저 화면과
  로그인 화면 말고는 우리 주소라도 **이 창에서는** 열지 않는다.

  다만 막기만 하니 대화에 인용한 기안 카드를 눌러도 아무 일이 없었다 —
  사람은 고장으로 본다(10/15 점검). 그래서 우리 주소의 메신저 밖 화면은
  **기본 브라우저로** 넘긴다(openOursInBrowser). 브라우저는 이 창과 세션
  (쿠키)을 나누지 않으니, 메신저 세션이 회사 화면으로 새는 길은 여전히 없다 —
  브라우저에서 따로 로그인해야 열린다. 남의 주소(대화 속 링크)는 전처럼
  기본 브라우저로 보낸다.
*/
const MESSENGER_PATHS = ['/messages', '/auth/'];
function isMessengerPath(url) {
  if (!isOurs(url)) return false;
  try {
    const { pathname } = new URL(url);
    return MESSENGER_PATHS.some((p) => pathname === p || pathname.startsWith(p));
  } catch {
    return false;
  }
}

/*
  우리 주소인가.

  **앞글자 비교(startsWith)로 보면 안 된다.** APP_ORIGIN 이
  'https://www.allywork.kr' 이라 'https://www.allywork.kr.evil.com' 이
  통과한다 — 공격자가 자기 도메인 앞에 붙이기만 하면 된다. origin 을
  통째로 견준다. 파싱이 안 되면 우리 것이 아니다.

  창을 만들기 전에 정해 둔다 — did-fail-load 처리기가 이보다 먼저
  등록되는데, 안쪽에 두면 나중에 순서를 건드릴 때 TDZ 로 터진다.
*/
/*
  바깥 링크를 운영체제로 넘길 때는 **웹 주소·메일·전화만** (2026-09-30).
  shell.openExternal 은 주소를 운영체제 기본 처리기에 그대로 넘긴다 — file: 이나 윈도우의
  특수 프로토콜이 섞이면 PC 의 프로그램이 뜰 수 있다(Electron 보안 지침).
  메신저 링크는 사람이 쓴 글에서 오므로 여기서 거른다.
*/
const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);
/*
  스토어 판의 '업데이트 확인' 이 여는 고정 주소 — Microsoft Store 의 '다운로드 및 업데이트'.
  사람이 쓴 글이 아니라 우리가 박아 둔 상수라 통째로 견줘 허용한다.
  운영체제로 넘기는 자리는 여전히 아래 한 곳뿐이다.
*/
const STORE_UPDATES_URL = 'ms-windows-store://downloadsandupdates';
function openExternalSafely(url) {
  try {
    if (url === STORE_UPDATES_URL || EXTERNAL_PROTOCOLS.has(new URL(url).protocol)) shell.openExternal(url);
  } catch {
    /* 못 읽는 주소는 열지 않는다 */
  }
}

/*
  우리 주소 중 메신저 밖 화면(기안·게시판 등) → 기본 브라우저 (10/15).
  **우리 origin 만** 받는다 — https/http 이고 origin 이 통째로 같아야 한다.
  남의 주소는 openExternalSafely 가 맡는다.
*/
function openOursInBrowser(url) {
  try {
    const u = new URL(url);
    if (u.origin !== APP_ORIGIN) return;
    // 운영체제로 넘기는 자리는 한 곳(openExternalSafely)만 — 프로토콜 거름도 거기서
    openExternalSafely(u.toString());
  } catch {
    /* 못 읽는 주소는 열지 않는다 */
  }
}

const isOurs = (url) => {
  try {
    return new URL(url).origin === APP_ORIGIN;
  } catch {
    return false;
  }
};

let win = null;
let tray = null;
let quitting = false;
// 켠 때 — 켜자마자 받은 업데이트는 바로 갈아끼운다(setupAutoUpdate)
const STARTED_AT = Date.now();
const INSTALL_ON_START_MS = 5 * 60 * 1000;
let unread = 0;

/*
  Windows 배너 알림의 조건 — AppUserModelID 가 바로가기와 일치해야
  알림 센터가 이 앱을 알아본다. 안 박으면 패키징 앱에서 배너가
  조용히 안 뜨는 수가 있다 (NSIS 바로가기의 appId 와 같은 값).
*/
if (process.platform === 'win32') {
  app.setAppUserModelId('kr.allywork.messenger');
}

/* 한 벌만 뜬다 — 두 번 실행하면 기존 창을 앞으로 */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

/*
  처음 켤 때 놓을 자리 — 화면 **우측 하단에 딱 붙인다.**

  메신저는 종일 띄워 두는 물건이다. 한가운데 뜨면 보던 것을 가려서
  매번 옆으로 끌게 된다. 오른쪽 아래는 알림이 뜨는 자리이기도 해서
  눈이 이미 그쪽을 본다.

  작업표시줄을 침범하지 않도록 workArea 를 쓴다(화면 전체 크기가 아니다).
  자리를 옮기면 그 자리를 기억하므로, 이 계산은 처음 한 번만 쓰인다.
*/
function cornerPosition(width, height) {
  const { workArea } = screen.getPrimaryDisplay();
  const margin = 8;
  return {
    x: Math.max(workArea.x, workArea.x + workArea.width - width - margin),
    y: Math.max(workArea.y, workArea.y + workArea.height - height - margin),
  };
}

/*
  저장해 둔 자리가 지금도 화면 안인지 본다.

  노트북에 모니터를 달아 쓰다가 빼면, 기억해 둔 x/y 가 **없는 화면**을
  가리킨다. 그러면 창이 보이지 않는 곳에 뜬다 — 트레이 아이콘은 있는데
  눌러도 아무 일이 안 일어나는 것처럼 보인다. 회사 PC 는 모니터를 뺐다
  꽂았다 한다.

  어느 화면에든 조금이라도 걸치면 그 자리를 쓰고, 아니면 버리고 처음처럼
  우측 하단에 놓는다.
*/
function onSomeScreen(bounds) {
  if (!bounds || typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return false;
  const margin = 40; // 제목줄이 이만큼은 보여야 잡아서 끌 수 있다
  return screen.getAllDisplays().some(({ workArea: a }) => {
    return (
      bounds.x + bounds.width > a.x + margin &&
      bounds.x < a.x + a.width - margin &&
      bounds.y + margin < a.y + a.height &&
      bounds.y >= a.y - 1
    );
  });
}

/*
  링크·이동 검사 — 메신저 창과 '대화방 새 창'(openRoomWindow) 이 같은 잣대를 쓴다 (2026-11-09).
  매개변수 이름을 win 으로 둔다: 웹 레포 check-logic 이 이 글자 그대로를 찾는다.
*/
function guardNavigation(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    // 우리 주소인데 메신저가 아니다 — 이 창에는 안 열고 기본 브라우저로
    if (isOurs(url) && !isMessengerPath(url)) {
      openOursInBrowser(url);
      return { action: 'deny' };
    }
    if (isOurs(url)) return { action: 'allow' };
    openExternalSafely(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isOurs(url) && !isMessengerPath(url)) {
      // 메신저 밖 우리 화면(기안 인용 카드 등) — 이 창은 그대로, 기본 브라우저로 연다
      event.preventDefault();
      openOursInBrowser(url);
      return;
    }
    if (!isOurs(url)) {
      event.preventDefault();
      openExternalSafely(url);
    }
  });
  /*
    되돌림(redirect)도 같이 막는다. will-navigate 는 처음 이동만 잡는다 —
    우리 주소로 들어갔다가 30x 로 남의 주소로 넘어가면 그건 안 잡힌다.
  */
  win.webContents.on('will-redirect', (event, url) => {
    if (isOurs(url) && !isMessengerPath(url)) {
      event.preventDefault();
      win.loadURL(APP_URL); // 메신저로 되돌린다
      return;
    }
    if (!isOurs(url)) {
      event.preventDefault();
      openExternalSafely(url);
    }
  });
}

// 내려받기 저장 창은 세션에 한 번만 건다
let downloadHooked = false;

function createWindow() {
  const stored = loadWindowState();
  const saved = onSomeScreen(stored) ? stored : null;
  const width = stored?.width || 380;
  const height = stored?.height || 600;
  const corner = cornerPosition(width, height);
  win = new BrowserWindow({
    /*
      기존 메신저와 같은 크기 — 실제로 띄워 놓은 창을 재니 363x582 였다.
      회사 메신저는 모니터 한켠에 종일 두는 물건이라 넓으면 자리를 뺏는다.
      960x720 은 웹 화면 기준이었지 상주 창 기준이 아니었다.
      넓히면 목록과 대화가 좌우로 갈라진다(웹이 768 부터 나눈다).
    */
    width,
    height,
    x: saved?.x ?? corner.x,
    y: saved?.y ?? corner.y,
    // 기본이 380x600 이므로 최소를 그 아래로 둔다
    minWidth: 320,
    minHeight: 480,
    title: '올리 메신저',
    autoHideMenuBar: true,
    // 그릴 준비가 되면 보인다 — '켤 때 트레이로만' 이면 안 보이고 트레이에만 앉는다
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      /*
        창을 트레이로 숨기거나 뒤로 보내도 방 목록 폴링(10초)이 돈다 (2026-11-02 실사용 점검).
        크로미움은 숨은 창의 타이머를 1분에 한 번까지 늦춘다 — 새 메시지 배너가 최대 1분 늦거나,
        그 사이 창을 열면 아예 안 떴다. 배너는 이 폴링이 새 메시지를 볼 때만 나간다.
      */
      backgroundThrottling: false,
    },
  });

  /*
    제목은 '올리 메신저' 로 못 박는다.

    BrowserWindow 의 title 은 웹 페이지의 <title> 이 덮어쓴다. 그래서
    좁은 창에 'Ally(올리) - HR의 모든 것 | 급여·근태·휴가 통합 관리' 가
    들어가 뒤가 잘렸다. 메신저 창이니 메신저라고만 적는다.
  */
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle('올리 메신저');
  });
  win.setTitle('올리 메신저');

  // 웹이 데스크톱을 알아보는 표식
  const ua = win.webContents.getUserAgent();
  win.webContents.setUserAgent(`${ua} AllyDesktop/${app.getVersion()}`);

  /*
    내려받기 저장 창 (2026-11-13 윈도우 M36 실기). 웹 메신저는 사진·파일을 blob: 주소에 이름을 붙여 받는다 —
    will-download 처리가 없으면 크로미움 기본 저장 창이 뜨는데, 제목이 'blob:https://…' 이고 메신저 창 뒤에
    숨어 떠서 눌러도 아무 일 없는 것처럼 보였다(창 목록에서 찾아야 했다). 메신저 창을 부모로 한 저장 창을
    띄우고, 파일 이름은 웹이 준 이름(캡처_1112_2314.png) 그대로, 자리는 '다운로드' 폴더로 시작한다.
    취소하면 받지 않는다. 다 받으면 알림 — 누르면 그 파일이 있는 폴더를 연다.
    세션은 하나라 창을 다시 만들어도 한 번만 건다(두 번 걸면 저장 창이 두 번 뜬다).
  */
  if (!downloadHooked) {
    downloadHooked = true;
    win.webContents.session.on('will-download', (_e, item) => {
      const name = item.getFilename() || '파일';
      const owner = win && !win.isDestroyed() ? win : undefined;
      const chosen = dialog.showSaveDialogSync(owner, {
        title: '내려받기',
        defaultPath: path.join(app.getPath('downloads'), name),
      });
      if (!chosen) {
        item.cancel();
        return;
      }
      item.setSavePath(chosen);
      item.once('done', (_ev, state) => {
        if (state === 'completed') notify('내려받기 완료', path.basename(chosen), () => shell.showItemInFolder(chosen));
        else if (state === 'interrupted') notify('내려받기 실패', `${path.basename(chosen)} — 다시 시도해 주세요`);
      });
    });
  }

  /*
    못 열면 알려 준다.

    이 프로그램은 윈도우 시작과 함께 뜬다 — **네트워크가 붙기 전에 뜨는
    일이 흔하다.** 전에는 그냥 크롬의 회색 오류 화면이 나왔고, 사람은
    프로그램이 고장 난 줄 알았다. 사정을 적고 다시 시도할 자리를 준다.

    **저절로도 다시 연다** (2026-11-11 윈도우 M4). 자동 실행은 트레이로 조용히
    뜨니 이 화면을 보는 사람이 없다 — 인터넷이 붙은 뒤에도 1분 넘게 이 화면에
    머물러, 메시지·알림이 하나도 안 왔다. 5초부터 두 배씩(최대 1분) 다시 열고,
    창 안에서도 'online' 이 오면 바로 연다. 우리 주소가 진짜로 열리면 간격을 되돌린다.

    실패해도 크롬은 오류 문서에 대해 did-finish-load 를 우리 주소로 한 번 더 쏜다.
    처음엔 그걸 '열렸다' 로 보고 방금 건 다시 열기를 지웠다(실제로 돌려 보다 찾음).
    그래서 다시 열기는 **아직 실패 화면(data:)에 있을 때만** 하고, 간격은 HTTP 응답이
    온 이동(did-navigate 200~399)에서만 되돌린다.
  */
  let retryTimer = null;
  let retryDelay = 5000;
  const scheduleRetry = () => {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      if (!win.isDestroyed() && win.webContents.getURL().startsWith('data:')) win.loadURL(APP_URL);
    }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 60_000);
  };
  win.webContents.on('did-navigate', (_e, url, code) => {
    if (isOurs(url) && code >= 200 && code < 400) retryDelay = 5000;
  });
  const showOffline = () => {
    const html = `<!doctype html><meta charset="utf-8">
      <style>
        body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
             font-family:'Malgun Gothic',system-ui,sans-serif;background:#f8fafc;color:#0f172a}
        .box{text-align:center;padding:24px}
        h1{font-size:15px;margin:0 0 6px}
        p{font-size:12.5px;color:#64748b;margin:0 0 16px;line-height:1.6}
        button{font:inherit;font-size:13px;padding:8px 18px;border:0;border-radius:8px;
               background:#0a7d43;color:#fff;cursor:pointer}
      </style>
      <div class="box">
        <h1>연결하지 못했습니다</h1>
        <p>인터넷 연결을 확인해 주세요.<br>연결되면 저절로 다시 엽니다.</p>
        <button onclick="location.replace('${APP_URL}')">다시 시도</button>
      </div>
      <script>addEventListener('online', () => location.replace('${APP_URL}'));</script>`;
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    scheduleRetry();
  };
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    if (code === -3) return; // 우리가 부른 취소
    /*
      **우리 주소를 못 열었을 때만** 이 화면을 보여준다.

      처음엔 실패면 무조건 띄웠는데, 그러면 바깥 링크를 눌렀을 때도 떴다 —
      will-navigate 가 막고 브라우저로 보낸 뒤 그 주소의 실패가 여기로
      올라온다. **브라우저로 보냈을 뿐인데 앱 창이 보던 화면을 잃었다.**
      (실제로 가짜 도메인으로 이동을 시도해 보다 찾았다.)
    */
    if (!isOurs(url)) return;
    showOffline();
  });

  win.loadURL(APP_URL);
  win.once('ready-to-show', () => {
    /*
      켤 때 트레이로만 — 윈도우 시작과 함께 뜨는 회사 메신저가 매번 창부터
      들이밀면 성가시다. 설정에서 끄고 켠다(기본 꺼짐 = 창을 보여 준다).
      사람이 직접 실행했을 때(두 번째 실행)는 second-instance 가 창을 올린다.
    */
    if (loadPrefs().hideOnStart === true) return;
    win.show();
  });

  /*
    닫기 = 숨기기. 회사 메신저는 꺼지면 안 된다 — 트레이/독에 남아
    알림과 뱃지를 계속 받는다. 진짜 종료는 트레이 메뉴에서.
  */
  win.on('moved', saveWindowState);
  win.on('resized', saveWindowState);
  win.on('close', (event) => {
    saveWindowState();
    if (!quitting) {
      event.preventDefault();
      if (process.platform === 'darwin') app.hide();
      else win.hide();
    }
  });

  /*
    올리 밖으로 나가는 링크(첨부 원본, 외부 URL)는 기본 브라우저로.

    **전에는 url.startsWith(APP_ORIGIN) 으로 봤다. 그건 앞글자 비교라
    뚫린다.**

        APP_ORIGIN = 'https://www.allywork.kr'
        'https://www.allywork.kr.evil.com/login'.startsWith(APP_ORIGIN) → true

    공격자가 자기 도메인에 allywork.kr 로 시작하는 이름을 붙이면
    (allywork.kr.evil.com) 그 페이지가 **앱 창 안에서** 열렸다. 그러면
    preload 다리(window.allyDesktop)까지 딸려 간다. 게다가 우리가 창
    제목을 '올리 메신저' 로 못 박아 두어서, **'올리 메신저' 라고 적힌
    창에 남의 로그인 화면**이 뜬다. 메시지에 링크 하나 던지면 된다.

    origin 을 통째로 견준다. 파싱이 실패하면 우리 것이 아니다.
    (2026-09-08)
  */
  /*
    권한은 전부 거절한다.

    Electron 은 크롬과 달리 **묻지 않고 대체로 내준다**(기본 처리기가
    허용에 가깝다). 메신저는 카메라·마이크·위치·클립보드 읽기가 필요
    없다. 알림도 우리 다리(ally:notify)로 나가지 웹 Notification 을
    쓰지 않는다. 필요해지면 그때 그것만 연다.
  */
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });

  // 깜빡이던 작업표시줄 단추는 창을 올리는 순간 멈춘다
  win.on('focus', () => {
    if (process.platform === 'win32') win.flashFrame(false);
  });

  guardNavigation(win);

  /*
    자동 로그아웃 주기 — 로그인한 지 n일이 지나면 세션을 지우고 로그인 화면으로 (9/10).
    로그인 시각은 로그인 화면 다음에 메신저가 열린 순간으로 잡는다.
  */
  win.webContents.on('did-navigate', (_event, url) => {
    try {
      const { pathname } = new URL(url);
      if (pathname.startsWith('/messages') && !loadPrefs().loginAt) {
        savePrefs({ loginAt: Date.now() });
      }
    } catch {
      /* 주소가 이상하면 그냥 둔다 */
    }
  });

  /*
    로그인한 적 있는 계정의 이메일을 프로그램 설정 파일(prefs)에 적어 두고, 로그인 창이 빈 채로 뜨면 채운다
    (2026-11-16 사장님 "로그인한 적 있는 사람한테는 이메일 저장 체크돼 있고 이메일 넣어 놓으면 안 되나").
    로그아웃 · 자동 로그아웃이 저장소를 지워도, 이 업데이트 전부터 로그인돼 있던 사람도 다음 로그인 창에 이메일이 있다.
    본인이 '이메일 기억'을 끈 적이 있으면(rememberEmail 'false') 넣지 않는다.
  */
  win.webContents.on('did-finish-load', () => {
    let pathname = '';
    try {
      pathname = new URL(win.webContents.getURL()).pathname;
    } catch {
      return;
    }
    if (pathname.startsWith('/messages')) {
      // '이메일 기억'을 끄고 로그인했으면 적어 둔 이메일도 지운다 — 끄면 다음 로그인 창은 비어 있어야 한다
      win.webContents
        .executeJavaScript(
          "localStorage.getItem('rememberEmail') === 'false' ? Promise.resolve('-off-') : fetch('/api/auth/session', { cache: 'no-store' }).then((r) => r.json()).then((j) => (j && j.user && j.user.email) || '').catch(() => '')"
        )
        .then((email) => {
          if (email === '-off-') {
            if (loadPrefs().lastEmail) savePrefs({ lastEmail: null });
            return;
          }
          if (typeof email === 'string' && email.includes('@') && loadPrefs().lastEmail !== email) savePrefs({ lastEmail: email });
        })
        .catch(() => {});
    } else if (pathname.startsWith('/auth/login')) {
      const email = loadPrefs().lastEmail;
      if (typeof email !== 'string' || !email.includes('@')) return;
      win.webContents
        .executeJavaScript(
          `(() => { if (localStorage.getItem('savedEmail') || localStorage.getItem('rememberEmail') === 'false') return false;` +
            ` localStorage.setItem('savedEmail', ${JSON.stringify(email)}); location.reload(); return true; })()`
        )
        .catch(() => {});
    }
  });
}

function trayIcon() {
  /*
    윈도우는 안 읽은 메시지가 있으면 트레이 아이콘에 빨간 점(tray-unread.png) (2026-11-09, CSR 박성완 팀장
    "하단 아이콘에 불이 들어오든지"). 창을 X 로 닫아 트레이에만 있으면 작업표시줄 단추도 오버레이도 없어서
    안 읽은 것을 알 길이 툴팁뿐이었다. 맥은 독 뱃지가 있으니 그대로.
  */
  const file =
    process.platform === 'darwin' ? 'trayTemplate.png' : unread > 0 ? 'tray-unread.png' : 'tray.png';
  return nativeImage.createFromPath(path.join(__dirname, 'assets', file));
}

/* 작업표시줄 오버레이(빨간 점) — 한 번 읽어 두고 다시 쓴다 */
let overlayCache = null;
function unreadOverlay() {
  if (!overlayCache) {
    overlayCache = nativeImage.createFromPath(
      path.join(__dirname, 'assets', 'unread.png')
    );
  }
  return overlayCache;
}

/** 세션을 지우고 로그인 화면으로. show 면 창도 앞으로 */
async function logoutSession(show) {
  if (!win || win.isDestroyed()) return;
  closeRoomWindows(); // 다른 사람이 쓰게 될 PC — 열어 둔 방 창도 닫는다
  /*
    로그인 창의 '이메일 기억' 두 값은 지운 뒤 다시 넣는다 (2026-11-16 CSR 박성완 팀장 문의) — 저장소를 통째로 지워
    '이메일 기억'을 켜 두었어도 로그아웃 뒤 이메일 칸이 비어 떴다. 대화 · 쓰던 글 같은 나머지는 그대로 지운다.
  */
  let keep = null;
  try {
    keep = await win.webContents.executeJavaScript(
      "JSON.stringify({ e: localStorage.getItem('savedEmail'), r: localStorage.getItem('rememberEmail') })"
    );
  } catch {
    keep = null;
  }
  try {
    await win.webContents.session.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'serviceworkers'],
    });
  } catch {
    /* 지우다 실패해도 다시 열기는 한다 */
  }
  savePrefs({ loginAt: null });
  unread = 0;
  if (tray && tray.rebuild) tray.rebuild();
  if (process.platform === 'win32') win.setOverlayIcon(null, '');
  if (process.platform === 'darwin') app.setBadgeCount(0);
  if (keep) {
    win.webContents.once('did-finish-load', () => {
      win.webContents
        .executeJavaScript(
          `(() => { const k = ${JSON.stringify(keep)}; const v = JSON.parse(k); const had = !localStorage.getItem('savedEmail');` +
            ` if (v.e) localStorage.setItem('savedEmail', v.e); if (v.r) localStorage.setItem('rememberEmail', v.r);` +
            ` if (had && v.e && location.pathname.startsWith('/auth/login')) location.reload(); })()`
        )
        .catch(() => {});
    });
  }
  win.loadURL(APP_URL);
  if (show) {
    win.show();
    win.focus();
  }
}

/*
  0 = 자동 로그아웃 안 함 — 기본 (2026-11-16 사장님 "메신저는 계속 로그인돼 있어야지"). 기본이 7일이라 11/9 에 로그인한
  CSR 메신저가 11/16 아침 일제히 로그인 화면으로 돌아갔다. 매장 공용 PC 처럼 필요한 곳만 설정에서 1 · 7 · 30일을 고른다.
*/
const AUTO_LOGOUT_DAYS = [0, 1, 7, 30];
const DEFAULT_AUTO_LOGOUT_DAYS = 0;
function autoLogoutDays() {
  const v = Number(loadPrefs().autoLogoutDays);
  return AUTO_LOGOUT_DAYS.includes(v) ? v : DEFAULT_AUTO_LOGOUT_DAYS;
}
/** 로그인한 지 주기를 넘겼으면 로그아웃. 켤 때와 한 시간마다 */
function enforceAutoLogout() {
  const at = Number(loadPrefs().loginAt);
  const days = autoLogoutDays();
  if (!at || days === 0) return;
  if (Date.now() - at > days * 24 * 60 * 60 * 1000) logoutSession(false);
}

function createTray() {
  tray = new Tray(trayIcon());
  const rebuild = () => {
    tray.setToolTip(unread > 0 ? `올리 메신저 — 안 읽음 ${unread}` : '올리 메신저');
    tray.setImage(trayIcon()); // 안 읽음 유무에 따라 빨간 점
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: unread > 0 ? `안 읽은 메시지 ${unread}개` : '새 메시지 없음',
          enabled: false,
        },
        { type: 'separator' },
        /*
          업데이트 — 사람이 누를 자리 (9/9, 사장님: "프로그램 안에서 업데이트 누르면 되나").
          켤 때와 4시간마다 알아서 확인하지만, 다 받은 판은 **종료할 때** 갈아끼운다.
          회사 메신저는 종료를 안 하니 여기서 바로 설치하고 다시 켤 수 있어야 한다.
        */
        ...updateMenuItems(),
        { type: 'separator' },
        {
          label: '열기',
          click: () => {
            if (win) {
              win.show();
              win.focus();
            }
          },
        },
        // 알림 시험 (2026-11-13 윈도우 G-F1) — 배너가 안 뜰 때 그 자리에서 새 알림을 띄워 본다(기록은 logs/notify.log)
        {
          label: '알림 시험',
          click: () => {
            if (Notification.isSupported()) showBanner({ title: '올리 메신저', body: '알림 시험입니다.', roomId: null, hide: 0 });
          },
        },
        // 스토어 판은 윈도우 설정 > 앱 > 시작 프로그램이 맡는다 — 여기서는 못 바꾼다
        ...(STORE
          ? []
          : [
              {
                label: '시작할 때 자동 실행',
                type: 'checkbox',
                checked: app.getLoginItemSettings().openAtLogin,
                click: (item) => {
                  app.setLoginItemSettings({ openAtLogin: item.checked });
                },
              },
            ]),
        {
          /*
            **로그아웃이 어디에도 없었다.**

            데스크톱은 웹 뼈대를 걷어내고 메신저만 그리는데, 로그아웃
            단추가 그 뼈대에 있었다. 그래서 한 번 로그인하면 나갈 길이
            없었다 — 세션은 Electron 프로필에 남아 재시작해도 유지된다.
            자리를 옮기거나 PC 를 물려주면 다음 사람이 전 사람 메신저를
            그대로 본다. 매장 공용 PC 면 더 그렇다.
          */
          label: '로그아웃',
          click: () => logoutSession(true),
        },
        { type: 'separator' },
        {
          label: '종료',
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ])
    );
  };
  rebuild();
  tray.on('click', () => {
    if (win) {
      win.show();
      win.focus();
    }
  });
  tray.rebuild = rebuild;
}

/*
  새 메시지 배너 — 웹이 '남이 보낸 새 메시지' 를 감지해 넘긴다.
  누르면 창을 앞으로 가져오고 그 방을 열라고 웹에 되돌려 준다.
*/
/*
  우리 창에서 온 것만 받는다.

  ipcMain 은 preload 를 가진 아무 webContents 에게서나 받는다. 창은 지금
  하나뿐이고 이동도 우리 origin 으로 묶었지만, 받는 쪽에서도 한 번 더
  본다 — 나중에 창을 하나 더 여는 날 이 검사가 없으면 조용히 뚫린다.
*/
const fromOurWindow = (event) =>
  !!win && !win.isDestroyed() && event.sender === win.webContents;

/*
  띄운 배너를 붙잡아 둔다 — 지역 변수로만 두면 가비지 수거로 사라져, 윈도우 알림 센터에 남은 배너를
  눌러도 'click' 이 안 오고 방이 안 열린다(Electron 알려진 동작). 닫히거나 눌리면 놓는다.
*/
const liveBanners = new Set();

/*
  대화방 새 창 — 기존 메신저 목록의 '새 창으로 열기' 처럼 방 하나를 따로 띄운다 (2026-11-09).
  주소는 ${APP_ORIGIN}/messages?room=<방 id>&solo=1 — 웹은 solo=1 이면 목록을 숨기고 그 방만 그린다.
  같은 방은 창 하나만(있으면 앞으로). 배지·배너는 메인 창 것만 받는다(fromOurWindow) — 새 창이
  같이 폴링해도 알림이 두 번 나가지 않는다.
*/
const roomWindows = new Map();
const ROOM_ID = /^[A-Za-z0-9-]{8,64}$/;
const isOurContents = (sender) =>
  (!!win && !win.isDestroyed() && sender === win.webContents) ||
  [...roomWindows.values()].some((w) => !w.isDestroyed() && w.webContents === sender);

function openRoomWindow(roomId) {
  const existing = roomWindows.get(roomId);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return true;
  }
  // 메인 창 왼쪽에 붙여 연다(화면 밖이면 메인 창 위에 조금 비켜서)
  const main = win && !win.isDestroyed() ? win.getBounds() : null;
  const width = 420;
  const height = main ? Math.max(main.height, 560) : 640;
  const area = screen.getDisplayMatching(main || { x: 0, y: 0, width, height }).workArea;
  let x = main ? main.x - width - 8 : undefined;
  let y = main ? main.y : undefined;
  if (main && x < area.x) {
    x = main.x + 32 * (roomWindows.size + 1);
    y = main.y + 32 * (roomWindows.size + 1);
  }
  const w = new BrowserWindow({
    width,
    height,
    x,
    y,
    minWidth: 320,
    minHeight: 400,
    title: '올리 메신저',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  w.on('page-title-updated', (event) => {
    event.preventDefault();
    w.setTitle('올리 메신저');
  });
  const ua = w.webContents.getUserAgent();
  w.webContents.setUserAgent(`${ua} AllyDesktop/${app.getVersion()}`);
  guardNavigation(w);
  w.once('ready-to-show', () => {
    w.show();
    w.focus();
  });
  w.on('closed', () => roomWindows.delete(roomId));
  roomWindows.set(roomId, w);
  w.loadURL(`${APP_ORIGIN}/messages?room=${encodeURIComponent(roomId)}&solo=1`);
  return true;
}

function closeRoomWindows() {
  for (const w of roomWindows.values()) if (!w.isDestroyed()) w.close();
  roomWindows.clear();
}

ipcMain.handle('ally:open-room-window', (event, roomId) => {
  if (!isOurContents(event.sender)) return false;
  const id = String(roomId || '');
  if (!ROOM_ID.test(id)) return false;
  return openRoomWindow(id);
});

/*
  화면 캡처(자르기) — 기존 메신저 입력칸의 캡처 단추처럼 (2026-11-09).
  누른 창을 잠깐 숨기고 → 마우스가 있는 화면을 찍어 → 덮개 창(assets/capture.html)에 깔고 →
  사람이 드래그한 네모만 잘라 클립보드에 그림으로 넣은 뒤 → 창을 되살려 '붙여넣기' 를 일으킨다.
  웹 입력칸은 붙여넣기의 clipboardData.files 를 이미 첨부로 받으므로 웹은 단추만 달면 된다.
  웹은 부르기 전에 입력칸에 포커스를 둔다. 클립보드 내용은 잘라낸 그림으로 바뀐다(기존 메신저도 같다).
  돌려주는 값: true = 붙여넣음, false = 취소·실패.
*/
let capture = null;
async function finishCapture(rect) {
  const c = capture;
  if (!c) return;
  capture = null;
  let ok = false;
  try {
    if (rect && rect.width >= 4 && rect.height >= 4) {
      const size = c.image.getSize();
      const sx = size.width / c.bounds.width;
      const sy = size.height / c.bounds.height;
      const crop = {
        x: Math.max(0, Math.round(rect.x * sx)),
        y: Math.max(0, Math.round(rect.y * sy)),
        width: Math.round(rect.width * sx),
        height: Math.round(rect.height * sy),
      };
      crop.width = Math.min(crop.width, size.width - crop.x);
      crop.height = Math.min(crop.height, size.height - crop.y);
      if (crop.width > 0 && crop.height > 0) {
        /*
          Electron 44 는 clipboard.writeImage 가 없어졌다(W3C 꼴 비동기 API 로 바뀜) —
          옛 이름으로 부르면 예외가 나서 조용히 '취소' 가 됐다. PNG 를 ClipboardItem 으로 쓴다.
        */
        const png = c.image.crop(crop).toPNG();
        await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
        ok = true;
      }
    }
  } catch {
    ok = false;
  }
  if (c.overlay && !c.overlay.isDestroyed()) c.overlay.destroy();
  if (c.host && !c.host.isDestroyed()) {
    c.host.show();
    c.host.focus();
  }
  if (ok && !c.target.isDestroyed()) {
    setTimeout(() => {
      if (!c.target.isDestroyed()) c.target.paste();
      c.resolve(true);
    }, 200);
  } else {
    c.resolve(false);
  }
}

async function startCapture(target) {
  if (capture) return false;
  const host = BrowserWindow.fromWebContents(target);
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (host) host.hide();
  await new Promise((r) => setTimeout(r, 250)); // 창이 화면에서 빠질 틈
  let image = null;
  try {
    const sf = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(display.bounds.width * sf),
        height: Math.round(display.bounds.height * sf),
      },
    });
    const src = sources.find((x) => String(x.display_id) === String(display.id)) || sources[0];
    image = src && !src.thumbnail.isEmpty() ? src.thumbnail : null;
  } catch {
    image = null;
  }
  if (!image) {
    if (host && !host.isDestroyed()) host.show();
    return false;
  }
  const overlay = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // 작업표시줄까지 덮는다 — 그냥 띄우면 윈도우가 작업 영역 높이로 줄여 그림이 찌그러졌다
    fullscreen: true,
    enableLargerThanScreen: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'capture-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlay.webContents.on('will-navigate', (e) => e.preventDefault());
  return new Promise((resolve) => {
    capture = { overlay, image, bounds: display.bounds, host, target, resolve };
    overlay.on('closed', () => {
      if (capture && capture.overlay === overlay) finishCapture(null);
    });
    overlay.webContents.once('did-finish-load', () => {
      overlay.webContents.send('ally:capture-image', image.toDataURL());
      overlay.setBounds(display.bounds);
      overlay.show();
      overlay.moveTop();
      overlay.focus();
    });
    overlay.loadFile(path.join(__dirname, 'assets', 'capture.html'));
  });
}

ipcMain.handle('ally:capture', (event) => {
  if (!isOurContents(event.sender)) return false;
  return startCapture(event.sender);
});
const fromCaptureOverlay = (event) =>
  !!capture && !capture.overlay.isDestroyed() && event.sender === capture.overlay.webContents;
ipcMain.on('ally:capture-done', (event, rect) => {
  if (!fromCaptureOverlay(event)) return;
  finishCapture(rect);
});
ipcMain.on('ally:capture-cancel', (event) => {
  if (!fromCaptureOverlay(event)) return;
  finishCapture(null);
});

ipcMain.on('ally:notify', (_event, payload) => {
  if (!fromOurWindow(_event)) return;
  if (!Notification.isSupported()) return;
  const { title, body, roomId, hideAfterSec, popWindow } = payload || {};
  /*
    '알림 대신 창 바로 띄우기' (기존 메신저 설정 › 대화 › 미팅룸 알림 시 '바로 띄우기', 2026-11-09).
    배너 없이 메신저 창을 앞으로 올리고 그 방을 연다.
  */
  if (popWindow === true) {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.moveTop();
    win.focus();
    if (process.platform === 'win32') win.flashFrame(true);
    if (roomId) win.webContents.send('ally:open-room', String(roomId));
    return;
  }
  /*
    '알림창 N초 뒤 숨기기' (기존 메신저 설정 › 알림 › 알림창 N초 후 자동 숨기기).
    hideAfterSec: 없음·0 = 윈도우 기본(약 5초), 1~3600 = 그 초 뒤 닫음, -1 = 누를 때까지 안 숨김.
    N초 뒤 닫으면 윈도우 알림 센터에서도 빠진다(Electron close() 동작).
  */
  /*
    윈도우에서는 '윈도우 기본'(0·값 없음)도 우리가 10초 뒤 닫는다 (2026-11-13 윈도우 G-F1 실측) — 접근성 설정 '알림 표시 시간' 이 긴 PC 는
    첫 배너가 저절로 안 닫히고 남아 뒤 알림이 모두 줄을 서 안 보였다(X 를 누르자 1분 밀린 알림이 그제야 떴다).
  */
  showBanner({ title, body, roomId, hide: Number(hideAfterSec) });
});

/*
  알림 기록 (2026-11-13 윈도우 G-F1) — 하루 가까이 켠 설치본에서 배너가 안 뜨고 알림 센터에만 쌓였다(껐다 켜면 정상).
  원인을 잡으려고 알림마다 show · failed · close · click 을 userData/logs/notify.log 에 한 줄씩 남긴다(1MB 에서 돌림).
  failed 면 한 번만 새로 띄우고, show 가 3초 안에 안 오면 기록만 한다.
*/
function notifyLog(event, extra = '') {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'notify.log');
    try {
      if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, path.join(dir, 'notify.old.log'));
    } catch {}
    fs.appendFileSync(file, `${new Date().toISOString()} ${event} live=${liveBanners.size}${extra ? ` ${extra}` : ''}\n`);
  } catch {}
}

function showBanner({ title, body, roomId, hide }, attempt = 0) {
  // 윈도우에서 '윈도우 기본'(0·값 없음)은 저절로 안 닫히는 PC 가 있어 10초 뒤 우리가 닫는다(3775d92) — 트레이 '알림 시험'도 같은 길(11/13 실기)
  if (process.platform === 'win32' && !(hide > 0) && hide !== -1) hide = 10;
  /*
    '알림창 N초 뒤 숨기기' (기존 메신저 설정 › 알림 › 알림창 N초 후 자동 숨기기).
    hide: 없음·0 = 윈도우 기본(약 5초), 1~3600 = 그 초 뒤 닫음, -1 = 누를 때까지 안 숨김.
    N초 뒤 닫으면 윈도우 알림 센터에서도 빠진다(Electron close() 동작).
  */
  const banner = new Notification({
    title: String(title || '올리 메신저'),
    body: String(body || ''),
    icon: appIcon(),
    timeoutType: hide === -1 ? 'never' : 'default',
    // 소리는 웹이 설정('알림 소리')대로 낸다 — 윈도우 기본 알림음까지 울면 끔으로 둬도 소리가 났다 (2026-11-10 윈도우 경우의 수)
    silent: true,
  });
  liveBanners.add(banner);
  const tag = `#${attempt}`;
  let shown = false;
  const release = () => liveBanners.delete(banner);
  const retry = (why) => {
    if (attempt > 0) return;
    notifyLog('retry', `${tag} ${why}`);
    showBanner({ title, body, roomId, hide }, attempt + 1);
  };
  banner.on('show', () => {
    shown = true;
    notifyLog('show', tag);
  });
  banner.on('close', () => {
    notifyLog('close', tag);
    release();
  });
  banner.on('failed', (_e, err) => {
    notifyLog('failed', `${tag} ${String(err || '')}`);
    release();
    retry('failed');
  });
  banner.on('click', () => {
    notifyLog('click', tag);
    release();
    if (!win) return;
    win.show();
    win.focus();
    if (roomId) win.webContents.send('ally:open-room', String(roomId));
  });
  notifyLog('notify', `${tag} hide=${hide}`);
  banner.show();
  // show 가 3초 안에 안 오면 기록만 — 다시 띄우면 센터에 두 번 쌓일 수 있어 다시 띄우기는 failed 때만
  setTimeout(() => {
    if (!shown) notifyLog('no-show-3s', tag);
  }, 3000);
  if (Number.isFinite(hide) && hide > 0) {
    setTimeout(() => {
      if (!liveBanners.has(banner)) return;
      banner.close();
      /*
        윈도우에서는 우리가 부른 close() 뒤에 'close' 이벤트가 오지 않는다(11/13 notify.log 실측 — live 가 1→2→3 으로 계속 늘었다).
        직접 놓는다. 하루 수백 개면 50개를 늘 쥐고 있었다.
      */
      notifyLog('closed-by-timer', tag);
      release();
    }, Math.min(Math.round(hide), 3600) * 1000);
  }
  // 오래 남는 것은 놓는다(알림 센터에 쌓인 채 잊힌 것)
  if (liveBanners.size > 50) liveBanners.delete(liveBanners.values().next().value);
}

/*
  웹의 게시판·결재 단추 → 기본 브라우저.

  상주 창은 메신저만 싣고 웹 뼈대를 걷어내므로, 이게 없으면 메신저에서
  게시판·결재로 갈 길이 없다. 기존 메신저는 왼쪽 아이콘으로 모듈을
  브라우저에 연다.

  **우리 origin 만 연다.** preload 다리가 넓어진 만큼, 웹이 뚫려 남의
  주소를 밀어 넣어도 여기서 버린다 — 링크 처리(setWindowOpenHandler)와
  같은 isOurs 잣대다.
*/
/* 9/10 — 'ally:open-external' 은 뺐다. 메신저 창은 메신저만 연다 */

/*
  메신저 설정 화면(웹)이 묻고 바꾸는 것들 — 이 PC 의 프로그램 값.
  모두 우리 창에서 온 요청만 받는다(fromOurWindow).
*/
ipcMain.handle('ally:get-info', (event) => {
  if (!fromOurWindow(event)) return null;
  return {
    version: app.getVersion(),
    store: STORE, // 스토어 판 — 자동 실행은 윈도우 설정에서, 업데이트는 스토어에서
    openAtLogin: STORE ? null : app.getLoginItemSettings().openAtLogin === true,
    hideOnStart: loadPrefs().hideOnStart === true,
    autoLogoutDays: autoLogoutDays(),
    update: updateInfo(),
    canUpdate: Boolean(updater) || STORE, // 스토어 판은 '업데이트 확인' 이 스토어를 연다
    // 이 판이 할 줄 아는 것 — 웹은 이걸 보고 단추·설정 칸을 그린다(옛 판엔 없다)
    features: ['capture', 'roomWindow', 'notifyHide', 'notifyPop', 'systemIdle', 'copyText', 'copyImage'],
  };
});
/*
  자동 자리비움은 이 PC 전체 입력으로 잰다 (2026-11-10 윈도우 실기) — 웹은 메신저 창 안의 마우스·키만 봐서
  엑셀로 일하는 사람도 설정 분이 지나면 동료에게 '자리비움' 으로 보였다. 초 단위 숫자 하나만 돌려준다.
*/
ipcMain.handle('ally:idle-seconds', (event) => {
  if (!fromOurWindow(event)) return null;
  return powerMonitor.getSystemIdleTime();
});
// 글 복사 — 창에 포커스가 없으면 navigator.clipboard 가 실패한다(조직도 우클릭 '메일 복사'). 글만, 2,000자까지
ipcMain.handle('ally:copy-text', (event, text) => {
  if (!fromOurWindow(event)) return false;
  const t = String(text || '').slice(0, 2000);
  if (!t) return false;
  clipboard.writeText(t);
  return true;
});
/*
  사진 복사 (2026-12-09 CSR '메신저에서 첨부 이미지 복사가 안 된다') — 이 창은 권한 요청을 전부 거절해서(위 setPermissionRequestHandler)
  웹의 navigator.clipboard.write 가 막힌다. 웹이 PNG 바이트를 넘기면 여기서 클립보드에 넣는다(캡처와 같은 방식). 30MB 까지.
*/
ipcMain.handle('ally:copy-image', async (event, bytes) => {
  if (!fromOurWindow(event)) return false;
  try {
    const png = Buffer.from(bytes || []);
    // PNG 머리(89 50 4E 47)가 아니면 받지 않는다
    if (png.length < 8 || png.length > 30 * 1024 * 1024 || png.readUInt32BE(0) !== 0x89504e47) return false;
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    return true;
  } catch {
    return false;
  }
});
ipcMain.handle('ally:set-open-at-login', (event, on) => {
  if (!fromOurWindow(event)) return false;
  if (STORE) return null; // 윈도우 설정 > 앱 > 시작 프로그램에서만 바뀐다
  app.setLoginItemSettings({ openAtLogin: Boolean(on) });
  if (tray && tray.rebuild) tray.rebuild();
  return app.getLoginItemSettings().openAtLogin === true;
});
ipcMain.handle('ally:set-auto-logout-days', (event, days) => {
  if (!fromOurWindow(event)) return null;
  const v = Number(days);
  if (!AUTO_LOGOUT_DAYS.includes(v)) return autoLogoutDays();
  /*
    바꾼 순간부터 센다 (2026-11-10 윈도우 전수) — 저장하자마자 검사하니, 로그인한 지 하루 넘은 사람이 '1일' 을 누르면
    그 자리에서 경고 없이 로그아웃됐다. 바꾸던 다른 설정이 날아간 줄 알았다.
  */
  savePrefs({ autoLogoutDays: v, loginAt: Date.now() });
  return v;
});
ipcMain.handle('ally:set-hide-on-start', (event, on) => {
  if (!fromOurWindow(event)) return false;
  return savePrefs({ hideOnStart: Boolean(on) }).hideOnStart === true;
});
ipcMain.handle('ally:check-updates', (event) => {
  if (!fromOurWindow(event)) return null;
  checkForUpdates(true);
  return updateInfo();
});
ipcMain.handle('ally:install-update', (event) => {
  if (!fromOurWindow(event)) return false;
  if (!updater || update.state !== 'downloaded') return false;
  quitting = true;
  updater.quitAndInstall(true, true);
  return true;
});

/* 웹(preload 다리)이 보내는 안 읽은 수 → 독 뱃지·트레이 */
ipcMain.on('ally:badge', (_event, count) => {
  if (!fromOurWindow(_event)) return;
  unread = Number(count) || 0;
  if (process.platform === 'darwin') {
    app.setBadgeCount(unread);
  }
  if (tray && tray.rebuild) tray.rebuild();
  /*
    Windows 는 작업표시줄 단추에 **오버레이 아이콘**을 붙인다.
    맥은 독에 숫자가 붙는데 윈도우에는 아무 표시가 없어서, 창을 내려 두면
    안 읽은 것이 있는지 트레이 툴팁을 열어야 알 수 있었다.
  */
  if (process.platform === 'win32' && win && !win.isDestroyed()) {
    if (unread > 0) {
      win.setOverlayIcon(unreadOverlay(), `안 읽은 메시지 ${unread}개`);
    } else {
      win.setOverlayIcon(null, '');
    }
  }
  // 창이 앞에 없으면(다른 프로그램을 보는 중·최소화) 작업표시줄 단추를 깜빡인다. 창을 올리면 멈춘다(focus).
  if (process.platform === 'win32' && win && !win.isDestroyed() && !win.isFocused() && unread > 0) {
    win.flashFrame(true);
  }
});

/*
  자동 업데이트 — 릴리즈 저장소(olly-desktop)의 새 버전을 보면
  내려받아 두었다가 종료할 때 갈아끼운다. 회사에 뿌린 뒤 고칠 때마다
  전원이 다시 받게 할 수는 없다.

  Windows 만 — macOS 자동 업데이트는 서명(공증)된 앱에서만 동작해서,
  지금은 조용히 건너뛴다.

  상태는 트레이 메뉴에 그린다(updateMenuItems). 사람이 '업데이트 확인' 을 누르면
  결과를 알림으로도 말해 준다 — 메뉴를 다시 열어 보게 하지 않는다.
  다 받으면 '지금 설치하고 다시 시작' 이 생긴다(quitAndInstall).
*/
let updater = null;
const update = { state: 'idle', version: null, percent: 0, manual: false, error: null };

/* 알림에 붙는 큰 마크(256px). 트레이 아이콘(32px)은 알림에 넣으면 흐리다 */
function appIcon() {
  return nativeImage.createFromPath(path.join(__dirname, 'assets', 'app.png'));
}

function notify(title, body, onClick) {
  try {
    const n = new Notification({ title, body, icon: appIcon() });
    if (onClick) n.on('click', onClick);
    n.show();
    /*
      윈도우에서는 저절로 안 닫히는 PC 가 있어(접근성 '알림 표시 시간') 배너가 남고 뒤 알림이 줄을 선다 —
      '내려받기 완료' 가 30초 넘게 남아 메시지 배너가 끝내 안 보였다(2026-11-13 윈도우 M36 실기, G-F1 과 같은 길).
      메시지 배너(showBanner)와 같이 10초 뒤 우리가 닫는다. '새 버전 준비됨' 은 종료 때 한 번 더 닫아도 된다.
    */
    if (process.platform === 'win32') {
      setTimeout(() => {
        try {
          n.close();
        } catch {
          /* 이미 닫혔다 */
        }
      }, 10_000);
    }
    return n;
  } catch {
    /* 알림 못 띄워도 동작엔 지장 없다 */
    return null;
  }
}

/*
  '새 버전 준비됨' 알림 — 붙잡아 두었다가 종료(갈아끼우기) 직전에 닫는다 (2026-11-09 실기).
  닫지 않으면 윈도우 알림 센터에 남아, 이미 새 판으로 바뀐 뒤에 옛 "0.1.21 준비됨" 이 다시 떴다.
  close() 는 알림 센터에서도 지운다.
*/
let updateBanner = null;
function closeUpdateBanner() {
  try {
    if (updateBanner) updateBanner.close();
  } catch {
    /* 이미 닫혔다 */
  }
  updateBanner = null;
}

function updateMenuItems() {
  const v = app.getVersion();
  const items = [];
  switch (update.state) {
    case 'checking':
      items.push({ label: `업데이트 확인 중 (현재 ${v})`, enabled: false });
      break;
    case 'downloading':
      items.push({ label: `새 버전 ${update.version} 받는 중 ${update.percent}%`, enabled: false });
      break;
    case 'downloaded':
      items.push({
        label: `새 버전 ${update.version} 설치하고 다시 시작`,
        click: () => {
          quitting = true;
          updater.quitAndInstall(true, true);
        },
      });
      break;
    case 'latest':
      items.push({ label: `최신 버전입니다 (${v})`, enabled: false });
      items.push({ label: '업데이트 확인', click: () => checkForUpdates(true) });
      break;
    case 'error':
      items.push({ label: '업데이트 확인 실패 — 다시 시도', click: () => checkForUpdates(true) });
      break;
    default:
      items.push({
        label: STORE ? `Microsoft Store 에서 업데이트 (현재 ${v})` : `업데이트 확인 (현재 ${v})`,
        click: () => checkForUpdates(true),
      });
  }
  return items;
}

function setUpdate(patch) {
  Object.assign(update, patch);
  if (tray && tray.rebuild) tray.rebuild();
  if (win && !win.isDestroyed()) {
    try {
      win.webContents.send('ally:update-state', updateInfo());
    } catch {
      /* 창이 막 닫히는 중이면 건너뛴다 */
    }
  }
}

/** 웹 설정 화면에 보내는 모양 */
function updateInfo() {
  return {
    state: update.state,
    version: update.version,
    percent: update.percent,
    error: update.error,
    current: app.getVersion(),
  };
}

function checkForUpdates(manual) {
  if (STORE) {
    // 스토어가 내려받아 갈아끼운다. 사람이 누르면 스토어의 '다운로드 및 업데이트' 를 연다.
    if (manual) openExternalSafely(STORE_UPDATES_URL);
    return;
  }
  if (!updater) {
    if (manual) notify('업데이트', '이 버전은 자동 업데이트를 지원하지 않습니다.');
    return;
  }
  if (update.state === 'checking' || update.state === 'downloading') return;
  if (update.state === 'downloaded') {
    if (manual) notify('업데이트', `새 버전 ${update.version} 준비됨 — 트레이 메뉴에서 설치합니다.`);
    return;
  }
  setUpdate({ state: 'checking', manual: Boolean(manual), error: null });
  updater.checkForUpdates().catch((e) => {
    setUpdate({ state: 'error', error: String(e && e.message ? e.message : e) });
    if (manual) notify('업데이트 확인 실패', '인터넷 연결을 확인하고 다시 시도해 주세요.');
  });
}

function setupAutoUpdate() {
  if (!app.isPackaged || process.platform !== 'win32' || STORE) return; // 스토어 판은 스토어가 갱신
  try {
    const { autoUpdater } = require('electron-updater');
    updater = autoUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('update-available', (info) => {
      setUpdate({ state: 'downloading', version: info.version, percent: 0 });
    });
    autoUpdater.on('update-not-available', () => {
      const manual = update.manual;
      setUpdate({ state: 'latest', manual: false });
      if (manual) notify('최신 버전입니다', `올리 메신저 ${app.getVersion()}`);
    });
    autoUpdater.on('download-progress', (p) => {
      setUpdate({ percent: Math.round(p.percent || 0) });
    });
    autoUpdater.on('update-downloaded', (info) => {
      setUpdate({ state: 'downloaded', version: info.version, percent: 100, manual: false });
      /*
        켜자마자(5분 안) 받은 것은 그 자리에서 조용히 갈아끼우고 다시 켠다 (2026-11-11 사장님 "컴터 키면 업데이트 따로 안 눌러도 잘 돼야지").
        '종료할 때 설치'만으로는 메신저를 끄지 않고 PC 를 끄는 사람(대부분)이 옛 판에 머물렀다 —
        윈도우 종료는 앱의 quit 를 거치지 않아 설치가 안 되고, 다음 부팅에도 또 '준비됨' 에서 멈췄다.
      */
      if (Date.now() - STARTED_AT < INSTALL_ON_START_MS) {
        quitting = true;
        autoUpdater.quitAndInstall(true, true);
        return;
      }
      // 누르면 바로 설치. 안 누르면 종료할 때 알아서 갈아끼운다
      closeUpdateBanner();
      updateBanner = notify(
        `올리 메신저 ${info.version} 준비됨`,
        '눌러서 지금 설치합니다. 그대로 두면 다음 실행 때 바뀝니다.',
        () => {
          quitting = true;
          autoUpdater.quitAndInstall(true, true);
        }
      );
    });
    autoUpdater.on('error', (e) => {
      const manual = update.manual;
      setUpdate({ state: 'error', manual: false, error: String(e && e.message ? e.message : e) });
      if (manual) notify('업데이트 확인 실패', '인터넷 연결을 확인하고 다시 시도해 주세요.');
    });

    checkForUpdates(false);
    setInterval(() => checkForUpdates(false), 4 * 60 * 60 * 1000);
  } catch {
    /* 업데이트 확인 실패는 메신저 동작과 무관 */
  }
}

/*
  개발 통로 — 사장님(9/13): "너만 들어갈 수 있는 통로를 만들면 되잖아,
  나한테 로그인해달라고 안 하게." 화면엔 아무것도 없다.
  userData 의 dev-session.json { token, email } 이 있을 때만, 서버의
  /api/dev/session 에 토큰을 보내 세션 쿠키를 받고 메신저를 다시 연다.
  토큰은 서버에 해시로만 있고 테스트회사에 묶여 있어 실사용 회사 계정은 못 연다.
  파일이 없으면(모든 사용자 PC) 이 함수는 아무것도 하지 않는다.
*/
const devSessionPath = () => path.join(app.getPath('userData'), 'dev-session.json');
async function applyDevSession() {
  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(devSessionPath(), 'utf-8'));
  } catch {
    return; // 파일 없음 = 보통 사용자
  }
  if (!win || !cfg || typeof cfg.token !== 'string' || typeof cfg.email !== 'string') return;
  try {
    const res = await win.webContents.session.fetch(`${APP_ORIGIN}/api/dev/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dev-token': cfg.token },
      body: JSON.stringify({ email: cfg.email }),
      credentials: 'include',
    });
    if (res.ok) win.loadURL(APP_URL);
    else console.warn('[dev-session]', res.status);
  } catch (err) {
    console.warn('[dev-session]', err && err.message);
  }
}

/*
  프로그램 메뉴 (10/15).

  메뉴를 안 정하면 Electron 기본 메뉴(File Edit View Window Help, 영어)가 붙는다.
  윈도우에서 Alt 를 누르면 그게 튀어나왔고, View 에 새로고침·개발자 도구까지 있었다.

  - 윈도우: 메뉴 없음(null). 잘라내기·복사·붙여넣기 단축키는 메뉴 없이도 된다.
  - 맥: 메뉴가 없으면 ⌘C·⌘V·⌘A 가 안 먹는다 — 편집 메뉴가 단축키를 쥔다.
    그래서 꼭 필요한 것만 한국어로 둔다.
  - 개발 실행(패키징 전)에서만 '개발' 메뉴에 새로고침·개발자 도구.
*/
function setupAppMenu() {
  const dev = !app.isPackaged;
  const devMenu = {
    label: '개발',
    submenu: [
      { label: '새로고침', role: 'reload' },
      { label: '개발자 도구', role: 'toggleDevTools' },
    ],
  };
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(dev ? Menu.buildFromTemplate([devMenu]) : null);
    return;
  }
  const template = [
    {
      label: '올리 메신저',
      submenu: [
        { label: '올리 메신저 정보', role: 'about' },
        { type: 'separator' },
        { label: '올리 메신저 가리기', role: 'hide' },
        { type: 'separator' },
        { label: '종료', role: 'quit' },
      ],
    },
    {
      label: '편집',
      submenu: [
        { label: '실행 취소', role: 'undo' },
        { label: '다시 실행', role: 'redo' },
        { type: 'separator' },
        { label: '잘라내기', role: 'cut' },
        { label: '복사', role: 'copy' },
        { label: '붙여넣기', role: 'paste' },
        { label: '전체 선택', role: 'selectAll' },
      ],
    },
    // 창 닫기(⌘W) — 닫기는 숨기기다(close 처리기)
    { label: '창', submenu: [{ label: '닫기', role: 'close' }, { label: '최소화', role: 'minimize' }] },
  ];
  if (dev) template.push(devMenu);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  setupAppMenu();
  setupAutoUpdate();
  /*
    첫 실행이면 자동 시작을 기본으로 켠다 — 회사 메신저는 켜 두는 것이
    기본값이어야 한다. 끄고 싶은 사람은 트레이 메뉴에서 끈다(기억된다).
  */
  const firstRunFlag = path.join(app.getPath('userData'), 'first-run-done');
  // 개발 실행(npm start)은 건너뛴다 — 개발 PC 로그인 항목에 'Electron' 이 쌓였다 (10/15)
  if (app.isPackaged && !STORE && !fs.existsSync(firstRunFlag)) {
    try {
      app.setLoginItemSettings({ openAtLogin: true });
      fs.writeFileSync(firstRunFlag, '1');
    } catch {
      /* 자동 시작 설정 실패는 치명이 아니다 */
    }
  }

  createWindow();
  createTray();
  applyDevSession(); // 개발 PC 에만 있는 파일이 있을 때만 — 위 주석 참고

  /*
    자동 로그아웃 — 창을 만든 뒤에 본다(로그아웃은 창의 세션을 지운다).
    처음엔 setupAutoUpdate 안에 뒀다가 개발 모드에선 안 돌았고, 다음엔 창보다
    먼저 불러 아무것도 안 했다(9/10, 심어 놓고 돌려 보다 잡음). 켤 때 + 한 시간마다.
  */
  enforceAutoLogout();
  setInterval(enforceAutoLogout, 60 * 60 * 1000);

  app.on('activate', () => {
    // macOS 독 아이콘 클릭 — 숨겨 둔 창을 다시
    if (win) win.show();
    else createWindow();
  });
});

app.on('before-quit', () => {
  closeUpdateBanner(); // 갈아끼우기 포함 모든 종료 — 옛 '준비됨' 알림을 알림 센터에 남기지 않는다
  quitting = true;
});

// 창을 다 닫아도 트레이에 산다 (메신저는 꺼지면 안 된다)
app.on('window-all-closed', () => {});
