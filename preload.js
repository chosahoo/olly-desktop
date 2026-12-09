/*
  웹 ↔ 껍데기 다리.

  웹(lib/desktop.ts)은 window.allyDesktop 이 있으면 데스크톱이라 보고
  안 읽은 수를 넘긴다. 노출은 이 한 가지뿐 — 다리가 넓으면 웹 취약점이
  로컬 권한으로 번진다.
*/
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('allyDesktop', {
  setBadge: (count) => ipcRenderer.send('ally:badge', Number(count) || 0),
  notify: (payload) =>
    ipcRenderer.send('ally:notify', {
      title: String(payload?.title || ''),
      body: String(payload?.body || ''),
      roomId: String(payload?.roomId || ''),
      // 알림창 N초 뒤 숨기기: 0·없음=윈도우 기본, 1~3600=그 초 뒤, -1=안 숨김 (2026-11-09)
      hideAfterSec: Number(payload?.hideAfterSec) || 0,
      // 알림 대신 창 바로 띄우기
      popWindow: payload?.popWindow === true,
    }),
  // 화면 일부를 잘라 지금 포커스된 입력칸에 붙여넣는다 — true=붙임, false=취소 (2026-11-09)
  captureScreen: () => ipcRenderer.invoke('ally:capture'),
  // 대화방 하나를 새 창으로 — 주소는 /messages?room=<id>&solo=1 (2026-11-09)
  openRoomWindow: (roomId) => ipcRenderer.invoke('ally:open-room-window', String(roomId || '')),
  // 9/10 — openExternal 은 뺐다. 메신저 창은 메신저만 연다
  /*
    메신저 설정 화면(웹 /messages › 설정)이 쓰는 것들 (9/9).
    이 PC 의 프로그램에 속한 값 — 자동 실행·트레이로 시작·업데이트·판 번호.
    읽기는 invoke(응답 있음), 바꾸기도 invoke 로 결과를 받는다.
  */
  // 이 PC 전체 입력이 없은 지 몇 초 — 자동 자리비움 (2026-11-10)
  idleSeconds: () => ipcRenderer.invoke('ally:idle-seconds'),
  // 글 복사 — 창 포커스와 무관하게 (2026-11-10)
  copyText: (text) => ipcRenderer.invoke('ally:copy-text', String(text || '').slice(0, 2000)),
  // 사진 복사 — PNG 바이트를 넘기면 클립보드에 넣는다 (2026-12-09, 0.1.26)
  copyImage: (bytes) => ipcRenderer.invoke('ally:copy-image', bytes),
  getInfo: () => ipcRenderer.invoke('ally:get-info'),
  setOpenAtLogin: (on) => ipcRenderer.invoke('ally:set-open-at-login', Boolean(on)),
  setHideOnStart: (on) => ipcRenderer.invoke('ally:set-hide-on-start', Boolean(on)),
  setAutoLogoutDays: (days) => ipcRenderer.invoke('ally:set-auto-logout-days', Number(days)),
  checkForUpdates: () => ipcRenderer.invoke('ally:check-updates'),
  installUpdate: () => ipcRenderer.invoke('ally:install-update'),
});

// 업데이트 상태가 바뀌면 웹에 알린다 — 설정 화면이 받아 그린다
ipcRenderer.on('ally:update-state', (_event, state) => {
  window.dispatchEvent(new CustomEvent('ally:update-state', { detail: state || {} }));
});

// 배너 클릭 → 웹에 '이 방을 열어라' 이벤트로 전달
ipcRenderer.on('ally:open-room', (_event, roomId) => {
  window.dispatchEvent(
    new CustomEvent('ally:open-room', { detail: { roomId: String(roomId || '') } })
  );
});
