window.__ModuleLoader__.load({
	id: "dsh-weixin",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/client.tsx
		const NS = "weixin";
		const PANEL_ID = "weixin";
		const REFRESH_INTERVAL_MS = 2e3;
		const VALID_STATES = /* @__PURE__ */ new Set([
			"disconnected",
			"starting",
			"waiting",
			"scanned",
			"need-verification",
			"connected",
			"error"
		]);
		const MAX_PROMPT_LENGTH = 8e3;
		const en = {
			title: "Weixin ClawBot",
			connectTitle: "Scan to connect Weixin ClawBot",
			connectedTitle: "Weixin ClawBot",
			status: "Status",
			disconnected: "Not connected",
			starting: "Preparing QR code…",
			waiting: "Waiting for QR scan",
			scanned: "Scanned; waiting for confirmation",
			needVerification: "Enter verification code",
			connected: "Connected",
			error: "Connection error",
			refreshQr: "Refresh QR code",
			statusChecking: "Checking connection…",
			cancel: "Cancel scan",
			verify: "Confirm",
			disconnect: "Unlink account",
			disconnectPrompt: "Unlink this Weixin account from DSH?",
			disconnectConfirm: "Confirm unlink",
			disconnectCancel: "Keep account connected",
			verifyHint: "Enter the numbers shown in Weixin on your phone.",
			botId: "Bot ID",
			requestFailed: "The local DSH service could not be reached. Try again shortly.",
			qrAlt: "Weixin login QR code",
			qrMissing: "The QR code is not available yet.",
			scanHint: "Scan this code with Weixin on your phone.",
			working: "Please wait…",
			settingsTitle: "Prompt and model",
			settingsDescription: "These settings apply to the next Weixin turn, including ongoing conversations.",
			promptLabel: "System prompt",
			promptHint: "Optional instructions for the Weixin assistant",
			promptCount: "{count} / 8000",
			modelLabel: "Model",
			followDefaultModel: "Follow DSH default",
			defaultModel: "DSH default: {model}",
			noModels: "Add a model in DSH Settings to select it here.",
			reasoningLabel: "Reasoning effort",
			providerDefault: "Provider default",
			saveSettings: "Save settings",
			settingsLoading: "Loading settings…",
			settingsSaving: "Saving…",
			settingsSaved: "Settings saved.",
			settingsFailed: "Could not load or save settings. Try again shortly.",
			promptTooLong: "Prompt must be 8,000 characters or fewer.",
			retrySettings: "Retry loading settings",
			savedRouteUnavailable: "saved route unavailable",
			savedReasoningUnavailable: "saved value unavailable"
		};
		const zh = {
			title: "微信 ClawBot",
			connectTitle: "扫码绑定 微信 ClawBot",
			connectedTitle: "微信 ClawBot",
			status: "连接状态",
			disconnected: "未绑定",
			starting: "正在准备二维码…",
			waiting: "等待扫码",
			scanned: "已扫码，等待确认",
			needVerification: "请输入验证码",
			connected: "已绑定",
			error: "连接出错",
			refreshQr: "刷新二维码",
			statusChecking: "正在检查绑定状态…",
			cancel: "取消扫码",
			verify: "确认",
			disconnect: "解除绑定",
			disconnectPrompt: "确定要解除此微信账号与 DSH 的绑定吗？",
			disconnectConfirm: "确认解除绑定",
			disconnectCancel: "保留当前绑定",
			verifyHint: "输入手机微信显示的数字",
			botId: "机器人 ID",
			requestFailed: "无法连接本机 DSH 服务，请稍后重试。",
			qrAlt: "微信登录二维码",
			qrMissing: "二维码暂不可用。",
			scanHint: "请使用手机微信扫一扫。",
			working: "正在处理…",
			settingsTitle: "提示词与模型",
			settingsDescription: "设置会应用于微信的下一轮对话，包括已有会话。",
			promptLabel: "系统提示词",
			promptHint: "为微信助手设置可选指令",
			promptCount: "{count} / 8000",
			modelLabel: "模型",
			followDefaultModel: "跟随 DSH 默认模型",
			defaultModel: "DSH 默认：{model}",
			noModels: "在 DSH 设置中添加可用模型后，就可以在这里选择。",
			reasoningLabel: "推理强度",
			providerDefault: "跟随模型默认设置",
			saveSettings: "保存设置",
			settingsLoading: "正在加载设置…",
			settingsSaving: "正在保存…",
			settingsSaved: "设置已保存。",
			settingsFailed: "无法加载或保存设置，请稍后重试。",
			promptTooLong: "提示词不能超过 8000 个字符。",
			retrySettings: "重新加载设置",
			savedRouteUnavailable: "已保存的路由当前不可用",
			savedReasoningUnavailable: "已保存的选项当前不可用"
		};
		/** Required Client services. */
		const inject = [
			"slots",
			"connection",
			"locale"
		];
		/** Register the Weixin page and its sidebar launcher. */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, {
				en,
				zh
			}), "dsh-weixin: page locale");
			const t = ctx.locale.bind(NS);
			const connection = ctx.get("connection");
			ctx.inject(["layout"], (pageCtx) => {
				const pageSlots = pageCtx.slots;
				if (pageSlots === void 0) return;
				const stopMain = pageSlots.inject("main", () => pageSlots.register({
					name: "main",
					key: PANEL_ID,
					inject: () => ({ connection }),
					locale: NS
				}, WeixinPanel));
				const stopSidebar = pageSlots.inject("sidebar.panellist", () => pageSlots.register({
					name: "sidebar.panellist",
					id: PANEL_ID,
					order: 40,
					label: () => t("title"),
					locale: NS
				}, WeixinSidebarIcon));
				return () => {
					stopSidebar();
					stopMain();
				};
			});
		}
		/** Render a small Weixin mark in the global panel list. */
		function WeixinSidebarIcon({ size }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				"aria-hidden": "true",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
						d: "M12 3.5c-4.7 0-8.5 3.1-8.5 7 0 2.2 1.3 4.2 3.4 5.4l-.8 3.1 3.5-1.8c.8.2 1.6.3 2.4.3 4.7 0 8.5-3.1 8.5-7s-3.8-7-8.5-7Z",
						stroke: "currentColor",
						strokeWidth: "1.8",
						strokeLinejoin: "round"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "9",
						cy: "10.5",
						r: ".9",
						fill: "currentColor"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "15",
						cy: "10.5",
						r: ".9",
						fill: "currentColor"
					})
				]
			});
		}
		/** Show either the QR binding flow or the minimal bound-account details. */
		function WeixinPanel({ t, connection }) {
			const titleId = (0, react.useId)();
			const titleRef = (0, react.useRef)(null);
			const [status, setStatus] = (0, react.useState)({ state: "disconnected" });
			const [statusLoaded, setStatusLoaded] = (0, react.useState)(false);
			const bound = statusLoaded && (status.state === "connected" || status.hasCredential === true);
			const [verificationCode, setVerificationCode] = (0, react.useState)("");
			const [pending, setPending] = (0, react.useState)(null);
			const [requestError, setRequestError] = (0, react.useState)(null);
			const [statusError, setStatusError] = (0, react.useState)(null);
			const [confirmingDisconnect, setConfirmingDisconnect] = (0, react.useState)(false);
			const [settings, setSettings] = (0, react.useState)({
				prompt: "",
				model: null
			});
			const [defaultModel, setDefaultModel] = (0, react.useState)(null);
			const [models, setModels] = (0, react.useState)([]);
			const [settingsLoaded, setSettingsLoaded] = (0, react.useState)(false);
			const [settingsPending, setSettingsPending] = (0, react.useState)(false);
			const [settingsError, setSettingsError] = (0, react.useState)(null);
			const [settingsNotice, setSettingsNotice] = (0, react.useState)(null);
			const [settingsRetry, setSettingsRetry] = (0, react.useState)(0);
			const controller = (0, react.useRef)(null);
			const refreshRef = (0, react.useRef)(null);
			const mutationGeneration = (0, react.useRef)(0);
			const pendingRef = (0, react.useRef)(false);
			const statusLoadedRef = (0, react.useRef)(false);
			const autoStartAttemptedRef = (0, react.useRef)(false);
			const previousConfirmRef = (0, react.useRef)(false);
			const disconnectButtonRef = (0, react.useRef)(null);
			const confirmButtonRef = (0, react.useRef)(null);
			const startAfterUnlinkRef = (0, react.useRef)(false);
			(0, react.useEffect)(() => {
				if (!bound) {
					setSettingsLoaded(false);
					return;
				}
				const activeController = controller.current;
				if (activeController === null) return;
				let mounted = true;
				setSettingsLoaded(false);
				setSettingsError(null);
				connection.rpc.call("/api", "dsh-weixin/settings", {}, activeController.signal).then((result) => {
					if (!mounted || activeController.signal.aborted) return;
					if (!result.ok) {
						setSettingsError(safeRpcError(result.error?.message, t("settingsFailed")));
						return;
					}
					const parsed = parseSettings(result.value);
					if (parsed === void 0) {
						setSettingsError(t("settingsFailed"));
						return;
					}
					setSettings(parsed.settings);
					setDefaultModel(parsed.defaultModel);
					setModels(parsed.models);
					setSettingsLoaded(true);
				}).catch(() => {
					if (mounted && !activeController.signal.aborted) setSettingsError(t("settingsFailed"));
				});
				return () => {
					mounted = false;
				};
			}, [
				bound,
				connection,
				settingsRetry,
				t
			]);
			(0, react.useEffect)(() => {
				const abort = new AbortController();
				controller.current = abort;
				statusLoadedRef.current = false;
				setStatusLoaded(false);
				pendingRef.current = false;
				setPending(null);
				let timer;
				let mounted = true;
				let refreshing = false;
				const refresh = async () => {
					if (timer !== void 0) {
						clearTimeout(timer);
						timer = void 0;
					}
					if (!mounted || refreshing || abort.signal.aborted) return;
					refreshing = true;
					const generation = mutationGeneration.current;
					try {
						const result = await connection.rpc.call("/api", "dsh-weixin/status", {}, abort.signal);
						if (!mounted || abort.signal.aborted) return;
						if (!result.ok) {
							if (generation === mutationGeneration.current) setStatusError(t("requestFailed"));
							return;
						}
						const next = parseStatus(result.value);
						if (next === void 0) {
							if (generation === mutationGeneration.current) setStatusError(t("requestFailed"));
							return;
						}
						if (generation !== mutationGeneration.current) return;
						setStatus(next);
						if (!statusLoadedRef.current) {
							statusLoadedRef.current = true;
							setStatusLoaded(true);
							if ((next.state === "waiting" || next.state === "disconnected" || next.state === "error" && !next.hasCredential) && !next.hasCredential && !autoStartAttemptedRef.current) {
								autoStartAttemptedRef.current = true;
								call("start", { refresh: true });
							}
						}
						setStatusError(null);
					} catch {
						if (mounted && !abort.signal.aborted) setStatusError(t("requestFailed"));
					} finally {
						refreshing = false;
						if (mounted && !abort.signal.aborted) timer = setTimeout(() => {
							refresh();
						}, REFRESH_INTERVAL_MS);
					}
				};
				refreshRef.current = refresh;
				refresh();
				return () => {
					mounted = false;
					if (timer !== void 0) clearTimeout(timer);
					refreshRef.current = null;
					if (controller.current === abort) {
						controller.current = null;
						pendingRef.current = false;
						setPending(null);
					}
					abort.abort();
				};
			}, [connection, t]);
			(0, react.useEffect)(() => {
				if (previousConfirmRef.current !== confirmingDisconnect) {
					(confirmingDisconnect ? confirmButtonRef : disconnectButtonRef).current?.focus();
					previousConfirmRef.current = confirmingDisconnect;
				}
			}, [confirmingDisconnect]);
			(0, react.useEffect)(() => {
				if (!bound && status.state === "disconnected" && pending === null && startAfterUnlinkRef.current) {
					startAfterUnlinkRef.current = false;
					autoStartAttemptedRef.current = true;
					requestAnimationFrame(() => titleRef.current?.focus());
					call("start");
				}
			}, [
				bound,
				pending,
				status.state
			]);
			const call = async (method, body = {}) => {
				const activeController = controller.current;
				if (pendingRef.current || activeController === null) return;
				pendingRef.current = true;
				mutationGeneration.current += 1;
				setPending(method === "start" && body.refresh === true ? "refresh" : method);
				setRequestError(null);
				try {
					const result = await connection.rpc.call("/api", `dsh-weixin/${method}`, body, activeController.signal);
					if (activeController.signal.aborted) return;
					if (!result.ok) setRequestError(safeRpcError(result.error?.message, t("requestFailed")));
					else {
						const next = parseStatus(result.value);
						if (next !== void 0) setStatus(next);
						else setRequestError(t("requestFailed"));
						if (method === "verify") setVerificationCode("");
						if (method === "disconnect" && next?.state === "disconnected") {
							startAfterUnlinkRef.current = true;
							setConfirmingDisconnect(false);
						}
					}
					await refreshRef.current?.();
				} catch {
					if (!activeController.signal.aborted) setRequestError(t("requestFailed"));
				} finally {
					if (controller.current === activeController) {
						pendingRef.current = false;
						setPending(null);
					}
				}
			};
			const refreshQr = async () => {
				await call("start", { refresh: true });
			};
			const saveSettings = async (event) => {
				event.preventDefault();
				if (settingsPending || settings.prompt.length > MAX_PROMPT_LENGTH) {
					if (settings.prompt.length > MAX_PROMPT_LENGTH) setSettingsError(t("promptTooLong"));
					return;
				}
				const activeController = controller.current;
				if (activeController === null) return;
				setSettingsPending(true);
				setSettingsError(null);
				setSettingsNotice(null);
				const model = settings.model === null ? null : { ...settings.model };
				try {
					const result = await connection.rpc.call("/api", "dsh-weixin/settings-save", {
						prompt: settings.prompt,
						model
					}, activeController.signal);
					if (!activeController.signal.aborted) {
						if (!result.ok) setSettingsError(safeRpcError(result.error?.message, t("settingsFailed")));
						else {
							const saved = parseSavedSettings(result.value);
							if (saved === void 0) setSettingsError(t("settingsFailed"));
							else {
								setSettings(saved);
								setSettingsNotice(t("settingsSaved"));
							}
						}
					}
				} catch {
					if (!activeController.signal.aborted) setSettingsError(t("settingsFailed"));
				} finally {
					if (!activeController.signal.aborted) setSettingsPending(false);
				}
			};
			const visibleState = !statusLoaded || pending === "start" || pending === "refresh" ? "starting" : status.state;
			const statusLabel = statusLoaded ? t(visibleState === "need-verification" ? "needVerification" : visibleState) : t("statusChecking");
			const activeLogin = [
				"starting",
				"waiting",
				"scanned",
				"need-verification"
			].includes(visibleState);
			const qr = safeQrDataUrl(status.qr);
			const title = bound ? t("connectedTitle") : t("connectTitle");
			const selectedModel = models.find((item) => modelKey(item) === modelKey(settings.model));
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsh-weixin-panel",
				style: {
					height: "100%",
					overflowY: "auto",
					boxSizing: "border-box",
					padding: "calc(var(--dsh-frame-leading-clearance, 0px) + 64px) clamp(16px, 4vw, 32px) 32px"
				},
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
        .dsh-weixin-panel,
        .dsh-weixin-panel * { box-sizing: border-box; }
        .dsh-weixin-panel .dsh-weixin-page {
          width: 100%;
          max-width: 400px;
          margin: 0 auto;
          color: var(--dsw-alias-label-primary, #1f2329);
          font-family: var(--dsw-font-family);
          font-size: 14px;
          line-height: 1.6;
          overflow-wrap: anywhere;
        }
        .dsh-weixin-panel .dsh-weixin-page h1 {
          margin: 0 0 10px;
          font-size: 24px;
          line-height: 1.4;
          font-weight: 600;
          text-wrap: balance;
        }
        .dsh-weixin-panel .dsh-weixin-hint,
        .dsh-weixin-panel .dsh-weixin-error { color: var(--dsw-alias-label-secondary, #666); }
        .dsh-weixin-panel .dsh-weixin-status { margin: 0; text-align: center; }
        .dsh-weixin-panel .dsh-weixin-error { margin: 12px 0; }
        .dsh-weixin-panel .dsh-weixin-qr {
          display: grid;
          justify-items: center;
          gap: 12px;
          width: 100%;
          margin: 4px 0 8px;
          text-align: center;
        }
        .dsh-weixin-panel .dsh-weixin-qr-frame {
          display: grid;
          place-items: center;
          width: min(232px, 100%);
          aspect-ratio: 1;
          padding: 8px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          border-radius: 16px;
          background: #fff;
        }
        .dsh-weixin-panel .dsh-weixin-qr img {
          display: block;
          width: 220px;
          max-width: 100%;
          height: auto;
        }
        .dsh-weixin-panel .dsh-weixin-hint { margin: 0; font-size: 13px; }
        .dsh-weixin-panel .dsh-weixin-bind-flow {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 14px;
        }
        .dsh-weixin-panel .dsh-weixin-actions { display: flex; justify-content: center; width: 100%; }
        .dsh-weixin-panel .dsh-weixin-bind-flow h1 { text-align: center; }
        .dsh-weixin-panel .dsh-weixin-bind-flow .dsh-weixin-error { margin: 0; text-align: center; }
        .dsh-weixin-panel .dsh-weixin-verify {
          width: 100%;
          max-width: 320px;
          margin: 0;
          text-align: center;
        }
        .dsh-weixin-panel .dsh-weixin-verify-controls {
          display: grid;
          grid-template-columns: minmax(0, 1fr) auto;
          gap: 8px;
        }
        .dsh-weixin-panel .dsh-weixin-account-card {
          overflow: hidden;
          border: 0;
          border-radius: 0;
          background: transparent;
        }
        .dsh-weixin-panel .dsh-weixin-account-row {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
          padding: 16px 0;
          border-top: 1px solid var(--dsw-alias-border-l2);
        }
        .dsh-weixin-panel .dsh-weixin-account-status { font-weight: 600; }
        .dsh-weixin-panel .dsh-weixin-status-dot {
          flex: none;
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--dsw-alias-state-success-primary, #22c55e);
        }
        .dsh-weixin-panel .dsh-weixin-status-dot-error { background: var(--dsw-alias-state-error-primary, #ef4444); }
        .dsh-weixin-panel .dsh-weixin-account-label { color: var(--dsw-alias-label-secondary, #666); }
        .dsh-weixin-panel .dsh-weixin-account-value { min-width: 0; margin-left: auto; text-align: right; }
        .dsh-weixin-panel .dsh-weixin-account-value code { overflow-wrap: anywhere; }
        .dsh-weixin-panel .dsh-weixin-account-divider { height: 1px; background: var(--dsw-alias-border-l2, #e5e7eb); }
        .dsh-weixin-panel .dsh-weixin-account-actions { padding-top: 12px; }
        .dsh-weixin-panel .dsh-weixin-settings {
          display: grid;
          gap: 14px;
          padding: 18px 0 4px;
          border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
        }
        .dsh-weixin-panel .dsh-weixin-settings h2 { margin: 0; font-size: 16px; line-height: 1.4; font-weight: 600; }
        .dsh-weixin-panel .dsh-weixin-settings p { margin: 0; }
        .dsh-weixin-panel .dsh-weixin-field { display: grid; gap: 6px; min-width: 0; }
        .dsh-weixin-panel .dsh-weixin-field label { font-weight: 500; }
        .dsh-weixin-panel .dsh-weixin-field textarea,
        .dsh-weixin-panel .dsh-weixin-field select {
          width: 100%; min-width: 0; min-height: 44px; padding: 9px 11px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); border-radius: 10px;
          background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1f2329);
          font: inherit;
        }
        .dsh-weixin-panel .dsh-weixin-field textarea { min-height: 120px; resize: vertical; line-height: 1.5; }
        .dsh-weixin-panel .dsh-weixin-field textarea:focus-visible,
        .dsh-weixin-panel .dsh-weixin-field select:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe)); outline-offset: 2px;
        }
        .dsh-weixin-panel .dsh-weixin-settings-meta { text-align: end; font-size: 12px; }
        .dsh-weixin-panel .dsh-weixin-settings-error { color: var(--dsw-alias-state-error-primary, #c62828); }
        .dsh-weixin-panel .dsh-weixin-settings-save { justify-self: start; }
        .dsh-weixin-panel .dsh-weixin-confirm {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          padding-top: 12px;
        }
        .dsh-weixin-panel .dsh-weixin-verify input {
          width: 100%;
          max-width: none;
          min-height: 48px;
          padding: 8px 12px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          border-radius: 12px;
          background: var(--dsw-alias-bg-layer-1, #fff);
          color: var(--dsw-alias-label-primary, #1f2329);
          font: inherit;
          font-size: 18px;
          letter-spacing: .16em;
          text-align: center;
        }
        .dsh-weixin-panel .dsh-weixin-verify input::placeholder {
          color: var(--dsw-alias-label-secondary, #666);
          font-size: 14px;
          letter-spacing: normal;
          opacity: 1;
        }
        .dsh-weixin-panel .dsh-weixin-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 44px;
          max-width: 100%;
          padding: 8px 16px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          border-radius: var(--dsw-radius-sm, 8px);
          background: var(--dsw-alias-bg-layer-1, #fff);
          color: var(--dsw-alias-label-primary, #1f2329);
          font: inherit;
          white-space: normal;
          overflow-wrap: anywhere;
          cursor: pointer;
        }
        .dsh-weixin-panel .dsh-weixin-button:hover:not(:disabled) { background: var(--dsw-alias-card-fill); }
        .dsh-weixin-panel .dsh-weixin-button-quiet {
          padding-inline: 12px;
          border-color: transparent;
          background: transparent;
          color: var(--dsw-alias-label-secondary);
        }
        .dsh-weixin-panel .dsh-weixin-button:disabled { cursor: not-allowed; opacity: 0.6; }
        .dsh-weixin-panel .dsh-weixin-button:focus-visible,
        .dsh-weixin-panel .dsh-weixin-verify input:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));
          outline-offset: 2px;
        }
        .dsh-weixin-panel .dsh-weixin-button-primary {
          border-color: var(--dsw-alias-button-primary-fill, #4d6bfe);
          background: var(--dsw-alias-button-primary-fill, #4d6bfe);
          color: var(--dsw-alias-label-primary-inverted, #fff);
        }
        .dsh-weixin-panel .dsh-weixin-button-primary:hover:not(:disabled) {
          border-color: var(--dsw-alias-button-primary-hover, #3b5cf0);
          background: var(--dsw-alias-button-primary-hover, #3b5cf0);
        }
        .dsh-weixin-panel .dsh-weixin-button-danger { color: var(--dsw-alias-state-error-primary, #c62828); }
        .dsh-weixin-panel .dsh-weixin-verify-controls button { min-width: 76px; border-radius: 12px; }
        .dsh-weixin-panel .dsh-weixin-confirm p { flex-basis: 100%; margin: 0; }
        .dsh-weixin-panel [role="status"] { color: var(--dsw-alias-label-secondary, #666); }
        @media (max-width: 480px) {
          .dsh-weixin-panel .dsh-weixin-page h1 { font-size: 22px; }
          .dsh-weixin-panel .dsh-weixin-account-row { flex-wrap: wrap; }
          .dsh-weixin-panel .dsh-weixin-verify input::placeholder { font-size: 13px; }
        }
      ` }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
					className: "dsh-weixin-page",
					"aria-labelledby": titleId,
					children: [
						bound && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h1", {
							id: titleId,
							children: title
						}),
						bound && (requestError || statusError || status.error) && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dsh-weixin-error",
							role: "alert",
							children: requestError ?? statusError ?? status.error
						}),
						bound ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dsh-weixin-account-card",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dsh-weixin-account-row dsh-weixin-account-status",
									role: "status",
									"aria-live": "polite",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dsh-weixin-account-label",
											children: t("status")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: `dsh-weixin-status-dot${status.state === "error" ? " dsh-weixin-status-dot-error" : ""}`,
											"aria-hidden": "true"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: statusLabel })
									]
								}),
								status.botId && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dsh-weixin-account-row",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: "dsh-weixin-account-label",
										children: t("botId")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: "dsh-weixin-account-value",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("code", { children: status.botId })
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { className: "dsh-weixin-account-divider" }),
								confirmingDisconnect ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dsh-weixin-confirm",
									role: "group",
									"aria-label": t("disconnectPrompt"),
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("disconnectPrompt") }),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											ref: confirmButtonRef,
											className: "dsh-weixin-button dsh-weixin-button-danger",
											type: "button",
											disabled: pending !== null,
											onClick: () => {
												call("disconnect");
											},
											children: pending === "disconnect" ? t("working") : t("disconnectConfirm")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											className: "dsh-weixin-button",
											type: "button",
											disabled: pending !== null,
											onClick: () => setConfirmingDisconnect(false),
											children: t("disconnectCancel")
										})
									]
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dsh-weixin-account-actions",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										ref: disconnectButtonRef,
										className: "dsh-weixin-button dsh-weixin-button-danger",
										type: "button",
										disabled: pending !== null,
										onClick: () => setConfirmingDisconnect(true),
										children: t("disconnect")
									})
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
									className: "dsh-weixin-settings",
									onSubmit: (event) => {
										saveSettings(event);
									},
									"aria-labelledby": `${titleId}-settings`,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
										id: `${titleId}-settings`,
										children: t("settingsTitle")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										id: `${titleId}-settings-description`,
										className: "dsh-weixin-hint",
										children: t("settingsDescription")
									})] }), !settingsLoaded ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [settingsError ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: "dsh-weixin-settings-error",
										role: "alert",
										children: settingsError
									}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										role: "status",
										children: t("settingsLoading")
									}), settingsError && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										className: "dsh-weixin-button",
										type: "button",
										onClick: () => setSettingsRetry((value) => value + 1),
										children: t("retrySettings")
									})] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dsh-weixin-field",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
													htmlFor: `${titleId}-prompt`,
													children: t("promptLabel")
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
													id: `${titleId}-prompt`,
													"aria-describedby": `${titleId}-settings-description ${titleId}-prompt-count`,
													value: settings.prompt,
													maxLength: MAX_PROMPT_LENGTH,
													placeholder: t("promptHint"),
													disabled: settingsPending,
													onChange: (event) => {
														setSettings({
															...settings,
															prompt: event.currentTarget.value
														});
														setSettingsError(null);
														setSettingsNotice(null);
													}
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
													className: "dsh-weixin-settings-meta",
													children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														id: `${titleId}-prompt-count`,
														children: t("promptCount").replace("{count}", String(settings.prompt.length))
													})
												})
											]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dsh-weixin-field",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
													htmlFor: `${titleId}-model`,
													children: t("modelLabel")
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
													id: `${titleId}-model`,
													"aria-describedby": models.length === 0 ? `${titleId}-model-hint` : void 0,
													value: settings.model === null ? "" : modelKey(settings.model),
													disabled: settingsPending,
													onChange: (event) => {
														const option = models.find((item) => modelKey(item) === event.currentTarget.value);
														setSettings({
															...settings,
															model: option ? {
																provider: option.provider,
																model: option.model
															} : null
														});
														setSettingsNotice(null);
													},
													children: [
														/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
															value: "",
															children: defaultModel ? t("defaultModel").replace("{model}", `${defaultModel.provider}/${defaultModel.model}`) : t("followDefaultModel")
														}),
														settings.model !== null && !models.some((item) => modelKey(item) === modelKey(settings.model)) && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("option", {
															value: modelKey(settings.model),
															children: [
																settings.model.provider,
																"/",
																settings.model.model,
																" · ",
																t("savedRouteUnavailable")
															]
														}),
														models.map((item) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("option", {
															value: modelKey(item),
															children: [
																item.providerLabel,
																" · ",
																item.label
															]
														}, modelKey(item)))
													]
												}),
												models.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
													id: `${titleId}-model-hint`,
													className: "dsh-weixin-hint",
													children: t("noModels")
												})
											]
										}),
										settings.model && ((selectedModel?.reasoningEfforts.length ?? 0) > 0 || settings.model.reasoningEffort) && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dsh-weixin-field",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												htmlFor: `${titleId}-reasoning`,
												children: t("reasoningLabel")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
												id: `${titleId}-reasoning`,
												value: settings.model.reasoningEffort ?? "",
												disabled: settingsPending,
												onChange: (event) => setSettings({
													...settings,
													model: {
														...settings.model,
														...event.currentTarget.value ? { reasoningEffort: event.currentTarget.value } : { reasoningEffort: void 0 }
													}
												}),
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
														value: "",
														children: t("providerDefault")
													}),
													settings.model.reasoningEffort && !selectedModel?.reasoningEfforts.some((effort) => effort.id === settings.model?.reasoningEffort) && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("option", {
														value: settings.model.reasoningEffort,
														children: [
															settings.model.reasoningEffort,
															" · ",
															t("savedReasoningUnavailable")
														]
													}),
													selectedModel?.reasoningEfforts.map((effort) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
														value: effort.id,
														children: effort.label
													}, effort.id))
												]
											})]
										}),
										settingsError && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
											className: "dsh-weixin-settings-error",
											role: "alert",
											children: settingsError
										}),
										settingsNotice && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
											role: "status",
											"aria-live": "polite",
											children: settingsNotice
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											className: "dsh-weixin-button dsh-weixin-button-primary dsh-weixin-settings-save",
											type: "submit",
											disabled: settingsPending || !settingsLoaded,
											children: settingsPending ? t("settingsSaving") : t("saveSettings")
										})
									] })]
								})
							]
						}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dsh-weixin-bind-flow",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h1", {
									id: titleId,
									ref: titleRef,
									tabIndex: -1,
									children: title
								}),
								visibleState !== "need-verification" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "dsh-weixin-status",
									role: "status",
									children: visibleState === "waiting" && qr ? t("scanHint") : statusLabel
								}),
								(requestError || statusError || status.error) && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "dsh-weixin-error",
									role: "alert",
									children: requestError ?? statusError ?? status.error
								}),
								visibleState === "waiting" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dsh-weixin-qr",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dsh-weixin-qr-frame",
										children: qr ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("img", {
											src: qr,
											alt: t("qrAlt"),
											width: 220,
											height: 220
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("qrMissing") })
									})
								}),
								visibleState === "need-verification" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("form", {
									className: "dsh-weixin-verify",
									onSubmit: (event) => {
										event.preventDefault();
										call("verify", { code: verificationCode });
									},
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dsh-weixin-verify-controls",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											id: `${titleId}-code`,
											name: "verificationCode",
											"aria-label": t("verifyHint"),
											placeholder: t("verifyHint"),
											autoComplete: "one-time-code",
											spellCheck: false,
											inputMode: "numeric",
											maxLength: 8,
											minLength: 4,
											pattern: "[0-9]{4,8}",
											value: verificationCode,
											onChange: (event) => setVerificationCode(event.currentTarget.value.replace(/\D/g, "").slice(0, 8))
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											className: "dsh-weixin-button dsh-weixin-button-primary",
											type: "submit",
											disabled: pending !== null || !/^\d{4,8}$/.test(verificationCode),
											children: pending === "verify" ? t("working") : t("verify")
										})]
									})
								}),
								(pending === "refresh" || visibleState === "waiting" || visibleState === "disconnected" || visibleState === "error") && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dsh-weixin-actions",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										className: "dsh-weixin-button dsh-weixin-button-quiet",
										type: "button",
										disabled: pending !== null || !statusLoaded,
										onClick: () => {
											refreshQr();
										},
										children: pending === "refresh" ? t("working") : t("refreshQr")
									})
								}),
								statusLoaded && activeLogin && visibleState !== "waiting" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dsh-weixin-actions",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										className: "dsh-weixin-button dsh-weixin-button-quiet",
										type: "button",
										disabled: pending !== null,
										onClick: () => {
											call("cancel");
										},
										children: pending === "cancel" ? t("working") : t("cancel")
									})
								})
							]
						})
					]
				})]
			});
		}
		/** Validate the Host image reference before passing it to an image element. */
		function safeQrDataUrl(value) {
			if (value === void 0 || value.length > 1e6) return void 0;
			return /^data:image\/png;base64,/i.test(value) ? value : void 0;
		}
		/** Validate the RPC value without trusting any fields from the Host response. */
		function parseStatus(value) {
			if (typeof value !== "object" || value === null) return void 0;
			const candidate = value;
			if (typeof candidate.state !== "string" || !VALID_STATES.has(candidate.state)) return void 0;
			return {
				state: candidate.state,
				...typeof candidate.qr === "string" ? { qr: candidate.qr } : {},
				...typeof candidate.error === "string" ? { error: candidate.error } : {},
				...typeof candidate.botId === "string" ? { botId: candidate.botId } : {},
				...candidate.hasCredential === true ? { hasCredential: true } : {}
			};
		}
		/** Surface only short Chinese errors supplied by the Host. */
		function safeRpcError(value, fallback) {
			if (typeof value !== "string" || value.length > 300 || !/[\u3400-\u9fff]/u.test(value)) return fallback;
			return value;
		}
		function modelKey(value) {
			return value ? JSON.stringify([value.provider, value.model]) : "";
		}
		function parseModelSelection(value) {
			if (value === null) return null;
			if (typeof value !== "object" || value === null) return void 0;
			const candidate = value;
			if (typeof candidate.provider !== "string" || typeof candidate.model !== "string") return void 0;
			return {
				provider: candidate.provider,
				model: candidate.model,
				...typeof candidate.reasoningEffort === "string" ? { reasoningEffort: candidate.reasoningEffort } : {}
			};
		}
		function parseSavedSettings(value) {
			if (typeof value !== "object" || value === null) return void 0;
			const candidate = value;
			const model = parseModelSelection(candidate.model);
			if (typeof candidate.prompt !== "string" || candidate.prompt.length > MAX_PROMPT_LENGTH || model === void 0) return void 0;
			return {
				prompt: candidate.prompt,
				model
			};
		}
		function parseSettings(value) {
			if (typeof value !== "object" || value === null) return void 0;
			const candidate = value;
			const settings = parseSavedSettings(candidate.settings);
			const defaultModel = parseModelSelection(candidate.defaultModel);
			if (settings === void 0 || defaultModel === void 0 || defaultModel === null || !Array.isArray(candidate.models)) return void 0;
			const models = [];
			for (const raw of candidate.models) {
				if (typeof raw !== "object" || raw === null) continue;
				const item = raw;
				if (typeof item.provider !== "string" || typeof item.providerLabel !== "string" || typeof item.model !== "string" || typeof item.label !== "string" || !Array.isArray(item.reasoningEfforts)) continue;
				const reasoningEfforts = item.reasoningEfforts.flatMap((rawEffort) => {
					if (typeof rawEffort !== "object" || rawEffort === null) return [];
					const effort = rawEffort;
					return typeof effort.id === "string" && typeof effort.label === "string" ? [{
						id: effort.id,
						label: effort.label
					}] : [];
				});
				models.push({
					provider: item.provider,
					providerLabel: item.providerLabel,
					model: item.model,
					label: item.label,
					reasoningEfforts
				});
			}
			return {
				settings,
				defaultModel,
				models
			};
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map