(() => {
  "use strict";
  const notify = (type, extra = {}) =>
    parent.postMessage({ type, attempt, ...extra }, location.origin);
  let started = false,
    unmount,
    attempt;
  let language = window.__LOCALBOX_CONTROLLER_CONFIG__?.language === "en" ? "en" : "ru";
  const text = (ru, en) => language === "ru" ? ru : en;
  function setLanguage(value) {
    if (!["ru", "en"].includes(value)) return;
    language = value;
    document.documentElement.lang = value;
    const loading = document.getElementById("loading");
    if (loading) loading.textContent = text("Подключаем контроллер…", "Loading controller…");
  }
  setLanguage(language);
  const NativeWebSocket = window.WebSocket;
  // Observe the game connection; never create a second player connection.
  window.WebSocket = class extends NativeWebSocket {
    constructor(...args) {
      super(...args);
      if (
        /\/api\/v2\/(?:rooms|audience)\/.+\/play(?:\?|$)/.test(String(args[0]))
      )
        this.addEventListener("message", (event) => {
          let message;
          try {
            message = JSON.parse(event.data);
          } catch {
            return;
          }
          if (message.opcode === "room/exit") notify("localbox:closed");
        });
    }
  };
  window.tv = {
    register(controller) {
      window.localboxController = controller;
    },
  };
  function load(url, type) {
    return new Promise((resolve, reject) => {
      const node = document.createElement(type === "css" ? "link" : "script");
      if (type === "css") {
        node.rel = "stylesheet";
        node.href = url;
      } else {
        node.type = "module";
        node.src = url;
      }
      node.onload = resolve;
      node.onerror = () =>
        reject(
          Error(
            text("Не удалось загрузить контроллер. Проверьте, установлен ли выбранный перевод или мод.", "Could not load the controller. Check that the selected translation or mod is installed."),
          ),
        );
      document.head.append(node);
    });
  }
  const messages = {
    1002: ["Игра отклонила подключение.", "The game rejected the connection."],
    2009: ["Комната уже закрыта для новых игроков.", "This room is closed to new players."],
    2010: ["Все места заняты.", "The room is full."],
    2013: ["Комната уже закрыта.", "This room has closed."],
    2019: ["Введите имя игрока.", "Enter a player name."],
    2023: ["Не удалось войти. Проверьте пароль и выбранный режим входа.", "Could not join. Check the room password and joining mode."],
  };
  window.addEventListener("message", async (event) => {
    if (
      event.origin !== location.origin ||
      event.source !== parent
    )
      return;
    if (event.data?.type === "localbox:language") {
      setLanguage(event.data.language);
      return;
    }
    if (event.data?.type !== "localbox:connect" || started) return;
    setLanguage(event.data.options.language);
    started = true;
    attempt = event.data.options.attempt;
    try {
      const { bundle, connect } = event.data.options;
      // URLs are supplied by the same-origin catalog, not by arbitrary page input.
      if (
        !bundle.script.startsWith("/localbox/assets/") ||
        bundle.css.some((url) => !url.startsWith("/localbox/assets/"))
      )
        throw Error(text("Неверный адрес контроллера.", "Invalid controller address."));
      await Promise.all(bundle.css.map((url) => load(url, "css")));
      await load(bundle.script, "js");
      if (!window.localboxController)
        throw Error(text("Этот контроллер не поддерживает подключение LocalBox.", "This controller does not support LocalBox connections."));
      const welcome = await window.localboxController.connect({
        ...connect,
        host: location.host,
        scheme: location.protocol === "https:" ? "wss" : "ws",
      });
      document.getElementById("loading").remove();
      unmount = window.localboxController.mount({
        welcome,
        room: bundle.game,
        app: bundle.game.appTag,
        type: "production",
        version: bundle.version,
        branch: bundle.language,
      });
      notify("localbox:joined", {
        session: {
          id: welcome.id,
          secret: welcome.secret,
          name: welcome.name || connect.name,
        },
      });
    } catch (error) {
      notify("localbox:error", {
        message:
          (messages[error.code] && text(...messages[error.code])) ||
          error.message ||
          text("Не удалось подключиться к игре.", "Could not connect to the game."),
      });
    }
  });
  window.addEventListener("beforeunload", () => {
    try {
      unmount?.();
    } catch {}
  });
  notify("localbox:ready");
})();
