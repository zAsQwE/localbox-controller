(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  function storage(kind) {
    const memory = new Map();
    return {
      getItem(key) {
        try {
          return window[kind].getItem(key);
        } catch {
          return memory.get(key) ?? null;
        }
      },
      setItem(key, value) {
        memory.set(key, String(value));
        try {
          window[kind].setItem(key, value);
        } catch {
          /* Storage can be disabled. */
        }
      },
      removeItem(key) {
        memory.delete(key);
        try {
          window[kind].removeItem(key);
        } catch {
          /* Use the in-memory session. */
        }
      },
    };
  }
  const persistent = storage("localStorage"),
    tabStorage = storage("sessionStorage");
  const strings = {
    en: {
      roomCode: "ROOM CODE",
      yourName: "NAME",
      join: "PLAY",
      translation: "VERSION",
      waitingCode: "WAITING FOR ROOM CODE",
      password: "ROOM PASSWORD",
      assetRights: "All rights to game assets belong to Jackbox Games.",
    },
  };
  const ru = {};
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    ru[node.dataset.i18n] = node.innerHTML;
  });
  let language = window.__LOCALBOX_CONTROLLER_CONFIG__?.language === "en" ? "en" : "ru";
  let room = null,
    variantTag,
    lookupVersion = 0,
    lookupAbort,
    joinVersion = 0,
    presenceSource,
    presenceCode = "",
    presenceWasLive = false,
    hostDeparted = false,
    session = null,
    joining = false,
    lastOptions = null;
  let identity;
  const randomId = () =>
    crypto.randomUUID?.() ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  async function claimIdentity() {
    let value =
      tabStorage.getItem("localbox:controller:identity") || randomId();
    const keep = () => {
      tabStorage.setItem("localbox:controller:identity", value);
      return value;
    };
    if (navigator.locks?.request) {
      return new Promise((resolve) => {
        const claim = () =>
          navigator.locks
            .request(
              "localbox-controller:" + value,
              { ifAvailable: true },
              (lock) => {
                if (!lock) {
                  value = randomId();
                  claim();
                  return;
                }
                resolve(keep());
                return new Promise(() => {});
              },
            )
            .catch(() => resolve(keep()));
        claim();
      });
    }
    if (window.BroadcastChannel) {
      const channel = new BroadcastChannel("localbox-controller-tabs"),
        doc = randomId();
      let ready = false;
      channel.onmessage = ({ data }) => {
        if (!data || data.identity !== value || data.doc === doc) return;
        if (data.type === "probe" && (ready || doc < data.doc))
          channel.postMessage({
            type: "claimed",
            identity: value,
            doc,
            target: data.doc,
          });
        if (data.type === "claimed" && data.target === doc && !ready)
          value = randomId();
      };
      channel.postMessage({ type: "probe", identity: value, doc });
      await new Promise((resolve) => setTimeout(resolve, 140));
      ready = true;
    }
    return keep();
  }
  const identityReady = claimIdentity().then((value) => {
    identity = value;
    return value;
  });
  function text(key, fallback) {
    return language === "en"
      ? strings.en[key] || fallback
      : ru[key] || fallback;
  }
  function applyLanguage() {
    document.documentElement.lang = language;
    const translatedNodes = new Set([
      ...document.querySelectorAll("[data-i18n]"),
    ]);
    translatedNodes.forEach((node) => {
      node.innerHTML = text(node.dataset.i18n, node.innerHTML);
    });
    $("name").placeholder = language === "ru" ? "ВАШЕ ИМЯ" : "YOUR NAME";
    $("code").placeholder =
      language === "ru" ? "ВВЕДИТЕ КОД КОМНАТЫ" : "ENTER ROOM CODE";
    if (room) renderRoom(room, true);
    else {
      const option = $("variant").querySelector("option");
      if (option) option.textContent = text("waitingCode", "ОЖИДАНИЕ КОДА");
    }
    $("game-frame").contentWindow?.postMessage(
      { type: "localbox:language", language }, location.origin,
    );
    for (const id of ["join-error"]) {
      const node = $(id);
      if (!node.hidden) node.textContent = localizedError(node.textContent);
    }
    if (joining) busy(true);
  }
  function setLanguage(value) {
    if (!["ru", "en"].includes(value) || value === language) return;
    language = value;
    if (lastOptions) lastOptions.language = value;
    applyLanguage();
  }
  function updateNameCount() {
    $("name-count").textContent = Math.max(
      0,
      $("name").maxLength - $("name").value.length,
    );
    updateJoinButton();
  }
  function updateJoinButton() {
    $("join-button").disabled =
      joining ||
      !room ||
      room.code !== normalizeCode($("code").value) ||
      !room.variants.some((variant) => variant.available) ||
      !validCode(normalizeCode($("code").value)) ||
      !$("name").value.trim();
  }
  $("name").addEventListener("input", updateNameCount);
  function error(message, id = "join-error") {
    const node = $(id);
    node.textContent = localizedError(message || "");
    node.hidden = !message;
  }
  const errorTranslations = [
    ["Такой комнаты пока нет. Проверьте код на экране игры.", "Room not found. Check the code on the game screen."],
    ["Хост вышел из комнаты.", "The host left the room."],
    ["Хост ещё не подключился к комнате.", "The host has not connected yet."],
    ["Не удалось проверить комнату. Проверьте соединение с LocalBox.", "Could not check the room. Check your LocalBox connection."],
    ["Этот перевод или мод не установлен.", "This translation or mod is not installed."],
    ["Введите код комнаты с общего экрана.", "Enter the room code from the big screen."],
  ];
  function localizedError(message) {
    const pair = errorTranslations.find((pair) => pair.includes(message));
    return pair ? pair[language === "ru" ? 0 : 1] : message;
  }
  function busy(value) {
    joining = value;
    updateJoinButton();
    $("join-button").firstElementChild.textContent = value
      ? language === "ru"
        ? "Подключаемся…"
        : "Connecting…"
      : text("join", "ИГРАТЬ");
  }
  function normalizeCode(value) {
    return value.normalize("NFC").replace(/\s/g, "").toLocaleUpperCase("ru-RU");
  }
  function validCode(value) {
    return (
      value.length >= 2 && value.length <= 24 && !/[\x00-\x1f/\\?#]/.test(value)
    );
  }
  async function json(url, options = {}) {
    const response = await fetch(url, { cache: "no-store", ...options });
    const body = await response.json();
    if (!response.ok)
      throw Error(
        body.error ||
          (language === "ru"
            ? "Не удалось выполнить запрос."
            : "Request failed."),
      );
    return body;
  }
  function renderRoom(found, localeChanged = false) {
    let selected =
      $("variant").value ||
      persistent.getItem("localbox:variant:" + found.appTag) ||
      "";
    if (
      (localeChanged || variantTag !== found.appTag) &&
      /^(ru|en):main$/.test(selected) &&
      !selected.startsWith(language + ":")
    ) selected = language + ":main";
    variantTag = found.appTag;
    $("room-name").hidden = false;
    $("room-name").textContent = language === "ru" ? found.name : found.english;
    $("room-name").title = $("room-name").textContent;
    const list = $("variant");
    list.disabled = false;
    list.replaceChildren();
    for (const variant of found.variants) {
      const option = document.createElement("option");
      option.value = variant.id;
      option.disabled = !variant.available;
      option.textContent =
        (variant.name ? variant.name + " · " : "") +
        (variant.id === "en:main" ? (language === "ru" ? "Оригинал · English" : "Original · English") : variant.id === "ru:main" && language === "en" ? "Main translation · Russian" : variant.label) +
        (variant.available
          ? ""
          : language === "ru"
            ? " · не установлен"
            : " · not installed");
      list.append(option);
    }
    const preferred =
      found.variants.find((v) => v.available && v.id === selected) ||
      found.variants.find((v) => v.available && v.id === language + ":main") ||
      found.variants.find((v) => v.available && v.id === "en:main") ||
      found.variants.find((v) => v.available);
    if (preferred) list.value = preferred.id;
    $("password").hidden = $("password-label").hidden = !found.password;
    updateJoinButton();
  }
  function clearRoom() {
    room = null;
    $("room-name").hidden = true;
    $("room-name").textContent = "";
    $("room-name").removeAttribute("title");
    $("variant").disabled = true;
    const option = document.createElement("option");
    option.textContent = text("waitingCode", "ОЖИДАНИЕ КОДА");
    $("variant").replaceChildren(option);
    $("password").hidden = $("password-label").hidden = true;
    $("password").value = "";
    updateJoinButton();
  }
  function invalidateRoom() {
    lookupVersion++;
    lookupAbort?.abort();
    lookupAbort = null;
    clearRoom();
  }
  function hostLeftMessage() {
    return language === "ru"
      ? "Хост вышел из комнаты."
      : "The host left the room.";
  }
  function watchRoom(code) {
    if (presenceCode === code && presenceSource) return;
    presenceSource?.close();
    presenceSource = null;
    presenceCode = code;
    presenceWasLive = false;
    hostDeparted = false;
    if (!validCode(code) || !window.EventSource) return;
    const source = new EventSource(
      "/localbox/controller/rooms/" + encodeURIComponent(code) + "/events",
    );
    presenceSource = source;
    source.onmessage = (event) => {
      if (presenceSource !== source) return;
      let state;
      try {
        state = JSON.parse(event.data);
      } catch {
        return;
      }
      if (state.exists && state.hostConnected) {
        presenceWasLive = true;
        hostDeparted = false;
        if (!room && !joining && !session) lookup(true);
        return;
      }
      hostDeparted = hostDeparted || presenceWasLive || !!session || joining;
      presenceWasLive = false;
      const message = hostDeparted
        ? hostLeftMessage()
        : state.exists
          ? language === "ru"
            ? "Хост ещё не подключился к комнате."
            : "The host has not connected yet."
          : language === "ru"
            ? "Такой комнаты пока нет. Проверьте код на экране игры."
            : "Room not found. Check the code on the game screen.";
      if (session || joining || lastOptions) returnToJoin(message);
      if (!state.exists) tabStorage.removeItem("localbox:resume:" + code);
      invalidateRoom();
      error(message);
    };
    source.onerror = () => {
      if (presenceSource !== source || session || joining) return;
      invalidateRoom();
      error(
        hostDeparted
          ? hostLeftMessage()
          : language === "ru"
            ? "Не удалось проверить комнату. Проверьте соединение с LocalBox."
            : "Could not check the room. Check your LocalBox connection.",
      );
    };
  }
  async function lookup(showError = true) {
    lookupAbort?.abort();
    const code = normalizeCode($("code").value),
      version = ++lookupVersion;
    if (!validCode(code)) {
      clearRoom();
      if (showError)
        error(
          language === "ru"
            ? "Введите код комнаты с общего экрана."
            : "Enter the room code from the big screen.",
        );
      return null;
    }
    const request = new AbortController();
    lookupAbort = request;
    try {
      const found = await json(
        "/localbox/controller/rooms/" + encodeURIComponent(code),
        { signal: request.signal },
      );
      if (version !== lookupVersion) return null;
      room = found;
      renderRoom(found);
      error("");
      return found;
    } catch (e) {
      if (version === lookupVersion && e.name !== "AbortError") {
        clearRoom();
        if (showError) error(e.message);
      }
      return null;
    } finally {
      if (lookupAbort === request) lookupAbort = null;
    }
  }
  $("code").addEventListener("input", () => {
    joinVersion++;
    busy(false);
    invalidateRoom();
    error("");
    const code = normalizeCode($("code").value);
    watchRoom(code);
    if (validCode(code)) lookup(true);
  });
  $("code").addEventListener("blur", () => {
    $("code").value = normalizeCode($("code").value);
  });
  $("variant").onchange = () => {
    if (room)
      persistent.setItem("localbox:variant:" + room.appTag, $("variant").value);
  };
  $("join-form").onsubmit = async (event) => {
    event.preventDefault();
    if (joining) return;
    const attempt = ++joinVersion;
    error("");
    const name = $("name").value.normalize("NFC").trim();
    if (!name || /[\x00-\x1f]/.test(name)) {
      error(
        language === "ru"
          ? "Напишите, как вас называть. Можно по-русски."
          : "Enter your name. Cyrillic names are welcome.",
      );
      $("name").focus();
      return;
    }
    busy(true);
    try {
      const found = await lookup(true);
      if (attempt !== joinVersion) return;
      if (!found) {
        busy(false);
        return;
      }
      const variant = found.variants.find(
        (v) => v.id === $("variant").value && v.available,
      );
      if (!variant)
        throw Error(
          language === "ru"
            ? "Для этой игры пока нет установленного контроллера. Загрузите client в лаунчере."
            : "Install a controller for this game in the launcher.",
        );
      await identityReady;
      if (attempt !== joinVersion) return;
      let resume;
      try {
        resume = JSON.parse(
          tabStorage.getItem("localbox:resume:" + found.code) || "null",
        );
      } catch {}
      if (resume?.userId !== identity) resume = null;
      const role = "player";
      if ((found.full || found.locked) && role === "player" && !resume)
        throw Error(
          language === "ru"
            ? "Комната уже закрыта для новых игроков."
            : "This room is closed to new players.",
        );
      const bundle = await json(
        "/localbox/controller/bundle?code=" +
          encodeURIComponent(found.code) +
          "&variant=" +
          encodeURIComponent(variant.id),
      );
      if (attempt !== joinVersion) return;
      lastOptions = {
        language,
        attempt: randomId(),
        bundle,
        connect: {
          code: found.code,
          name,
          role,
          password: $("password").value || undefined,
          userId: identity,
          ...(resume && resume.role === role
            ? { id: resume.id, secret: resume.secret }
            : {}),
        },
      };
      tabStorage.setItem("localbox:name", name);
      tabStorage.setItem("localbox:code", found.code);
      persistent.setItem("localbox:variant:" + found.appTag, variant.id);
      $("game-frame").src = "/localbox/controller/play";
      $("join-view").hidden = true;
      $("play-view").hidden = false;
      $("shell").classList.add("lb-playing");
    } catch (e) {
      if (attempt !== joinVersion) return;
      error(e.message);
      busy(false);
    }
  };
  function returnToJoin(message = "") {
    joinVersion++;
    session = null;
    lastOptions = null;
    $("game-frame").src = "about:blank";
    $("play-view").hidden = true;
    $("join-view").hidden = false;
    $("shell").classList.remove("lb-playing");
    busy(false);
    if (message) error(message);
  }
  window.addEventListener("message", (event) => {
    if (
      event.origin !== location.origin ||
      event.source !== $("game-frame").contentWindow
    )
      return;
    const data = event.data;
    if (!data || typeof data.type !== "string") return;
    if (
      data.type !== "localbox:ready" &&
      (!lastOptions || data.attempt !== lastOptions.attempt)
    )
      return;
    if (data.type === "localbox:ready" && lastOptions)
      $("game-frame").contentWindow.postMessage(
        { type: "localbox:connect", options: lastOptions },
        location.origin,
      );
    if (data.type === "localbox:joined") {
      busy(false);
      session = { ...data.session, code: room.code };
      if (session.id != null)
        tabStorage.setItem(
          "localbox:resume:" + room.code,
          JSON.stringify({
            ...session,
            userId: identity,
            role: lastOptions.connect.role,
          }),
        );
    }
    if (data.type === "localbox:error") returnToJoin(data.message);
    if (data.type === "localbox:closed") {
      tabStorage.removeItem(
        "localbox:resume:" + (session?.code || lastOptions.connect.code),
      );
      hostDeparted = true;
      returnToJoin(hostLeftMessage());
      invalidateRoom();
    }
  });
  $("name").value = tabStorage.getItem("localbox:name") || "";
  $("code").value = normalizeCode(
    new URL(location.href).searchParams.get("code") ||
      tabStorage.getItem("localbox:code") ||
      "",
  );
  updateNameCount();
  applyLanguage();
  const languageEvents = new EventSource("/localbox/controller/events");
  languageEvents.onmessage = (event) => {
    try { setLanguage(JSON.parse(event.data).language); } catch { /* Keep the last valid locale. */ }
  };
  if ($("code").value) {
    watchRoom($("code").value);
    lookup(true);
  }
  window.addEventListener("beforeunload", () => {
    languageEvents.close();
    presenceSource?.close();
    lookupAbort?.abort();
  });
})();
