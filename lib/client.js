window.__ModuleLoader__.load({
	id: "dsh-weixin",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/channel-access-panel.tsx
		const permissionLabels = {
			"send.text": "向扫码账号发送文字",
			"send.file": "向扫码账号发送文件",
			"inbound.explicit": "接收明确点名的请求",
			"inbound.auto": "接收自动分派的请求",
			"interaction.reply": "在当前任务中回复或追问"
		};
		const messagingPermissions = [
			"inbound.auto",
			"interaction.reply",
			"send.text"
		];
		const routeDecision = {
			default: "ClawBot 对话",
			invoke: "新开业务会话",
			continue: "续接业务会话",
			clarify: "等待确认",
			confirm: "确认澄清选项",
			repeatClarification: "继续澄清",
			catalog: "能力列表",
			failed: "分派失败"
		};
		const routeStrategy = {
			scope: "通道范围",
			media: "媒体消息",
			choice: "用户确认",
			exact: "明确匹配",
			model: "模型判断"
		};
		const routeOutcome = {
			handled: "已处理",
			selected: "已选中",
			queued: "已入箱",
			rejected: "未投递",
			unavailable: "暂不可用"
		};
		const routeTime = new Intl.DateTimeFormat("zh-CN", {
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit"
		});
		const statusLabels = {
			pending: "待审批",
			approved: "已授权",
			denied: "已拒绝",
			revoked: "已撤回"
		};
		function ChannelAccessPanel({ connection }) {
			const [open, setOpen] = (0, react.useState)(false);
			const [view, setView] = (0, react.useState)();
			const [error, setError] = (0, react.useState)("");
			const [pending, setPending] = (0, react.useState)(false);
			const [request, setRequest] = (0, react.useState)();
			const [revision, setRevision] = (0, react.useState)(0);
			(0, react.useEffect)(() => {
				if (!open) return;
				const controller = new AbortController();
				async function load() {
					setPending(true);
					setError("");
					try {
						const action = request ? "channel-decide" : "channel-access";
						const result = await connection.rpc.call("/api", `dsh-weixin/${action}`, request ?? {}, controller.signal);
						if (controller.signal.aborted) return;
						if (!result.ok || !result.value || typeof result.value !== "object" || !Array.isArray(result.value.requests)) {
							setError(request ? "无法更新授权，请刷新后重试。" : "无法读取通道授权，请重试。");
							return;
						}
						setView(result.value);
					} catch {
						if (!controller.signal.aborted) setError("无法连接本机 DSH 服务，请重试。");
					} finally {
						if (!controller.signal.aborted) setPending(false);
					}
				}
				load();
				return () => controller.abort();
			}, [
				connection,
				open,
				request,
				revision
			]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", {
				className: "dsh-weixin-channel",
				open,
				onToggle: (event) => {
					setRequest(void 0);
					setOpen(event.currentTarget.open);
				},
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
        .dsh-weixin-channel { max-width: 640px; margin-top: 20px; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
        .dsh-weixin-channel summary { padding: 14px 0; font-weight: 600; cursor: pointer; }
        .dsh-weixin-channel summary:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, #4d6bfe); outline-offset: 2px; }
        .dsh-weixin-channel .channel-summary, .dsh-weixin-channel .channel-actions {
          display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
        }
        .dsh-weixin-channel .channel-actions { justify-content: flex-start; margin-top: 8px; }
        .dsh-weixin-channel p { margin: 6px 0; }
        .dsh-weixin-channel .channel-requests { list-style: none; padding: 0; margin: 0; }
        .dsh-weixin-channel .channel-requests > li { padding: 14px 0; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
        .dsh-weixin-channel .channel-permissions { padding-left: 20px; }
      ` }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", { children: "通道授权" }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						"aria-busy": pending,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "channel-summary",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "dsh-weixin-hint",
									children: view?.routing ? "内置 SuperAgent · 模型统一决策" : view ? `智能分派${view.smartRouting ? "已启用" : "未启用"}` : "正在读取通道状态"
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dsh-weixin-button dsh-weixin-button-quiet",
									disabled: pending,
									onClick: () => {
										setRequest(void 0);
										setRevision((value) => value + 1);
									},
									children: "刷新"
								})]
							}),
							error && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								role: "alert",
								children: error
							}),
							Boolean(view?.routing?.recent.length) && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", { children: "最近的路由决定" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
								className: "channel-requests",
								children: view?.routing?.recent.map((entry, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", { children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("time", { children: routeTime.format(entry.at) }),
									" · ",
									routeDecision[entry.decision] ?? "路由决定",
									entry.capability && ` · ${entry.capability}`,
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dsh-weixin-hint",
										children: [
											routeStrategy[entry.strategy] ?? "内置路由",
											" · ",
											routeOutcome[entry.outcome] ?? "已记录",
											entry.replied && " · 微信接口已接受回复"
										]
									})
								] }, `${entry.at}-${index}`))
							})] }),
							view && !view.ready && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: "微信通道服务暂不可用。" }),
							view?.ready && view.requests.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: "已安装的插件申请使用微信通道后，会显示在这里。" }),
							view && view.requests.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
								className: "channel-requests",
								children: view.requests.map((item) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", { children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "channel-summary",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: item.target ? `${item.consumer} · ${item.target}` : item.consumer }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dsh-weixin-hint",
											children: statusLabels[item.status]
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: "dsh-weixin-hint",
										children: item.source
									}),
									item.description && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: item.description }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
										className: "channel-permissions",
										children: item.permissions.length === messagingPermissions.length && messagingPermissions.every((permission) => item.permissions.includes(permission)) ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: "通过微信接收请求、回复并主动发送文字" }) : item.permissions.map((permission) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: permissionLabels[permission] }, permission))
									}),
									item.status === "pending" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "channel-actions",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dsh-weixin-button dsh-weixin-button-primary",
											disabled: pending,
											onClick: () => setRequest({
												id: item.id,
												decision: "approved"
											}),
											children: "批准申请"
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dsh-weixin-button",
											disabled: pending,
											onClick: () => setRequest({
												id: item.id,
												decision: "denied"
											}),
											children: "拒绝"
										})]
									}),
									item.status === "approved" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "channel-actions",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dsh-weixin-button dsh-weixin-button-danger",
											disabled: pending,
											onClick: () => setRequest({
												id: item.id,
												decision: "revoked"
											}),
											children: "撤回授权"
										})
									}),
									(item.status === "denied" || item.status === "revoked") && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "channel-actions",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dsh-weixin-button",
											disabled: pending,
											onClick: () => setRequest({
												id: item.id,
												decision: "approved"
											}),
											children: "重新授权"
										})
									})
								] }, item.id))
							})
						]
					})
				]
			});
		}
		// src/message-history-panel.tsx
		const emptyPage = { items: [] };
		/** A compact, timestamped message stream with a route and content inspector. */
		function MessageHistoryPanel({ connection, t }) {
			const titleId = (0, react.useId)();
			const [direction, setDirection] = (0, react.useState)("all");
			const [page, setPage] = (0, react.useState)(emptyPage);
			const [selectedId, setSelectedId] = (0, react.useState)();
			const [details, setDetails] = (0, react.useState)();
			const [loading, setLoading] = (0, react.useState)(true);
			const [loadingMore, setLoadingMore] = (0, react.useState)(false);
			const [detailLoading, setDetailLoading] = (0, react.useState)(false);
			const [detailError, setDetailError] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(false);
			const controller = (0, react.useRef)();
			const detailController = (0, react.useRef)();
			const load = (0, react.useCallback)(async (filter, before) => {
				const append = Boolean(before);
				controller.current?.abort();
				const abort = new AbortController();
				controller.current = abort;
				if (append) setLoadingMore(true);
				else {
					setLoading(true);
					setError(false);
					setPage(emptyPage);
				}
				try {
					const body = {};
					if (filter !== "all") body.direction = filter;
					if (before) body.before = before;
					const result = await connection.rpc.call("/api", "dsh-weixin/message-history", body, abort.signal);
					if (abort.signal.aborted) return;
					if (!result.ok || !isPage(result.value)) {
						setError(true);
						return;
					}
					const nextPage = result.value;
					setPage((previous) => append ? {
						items: [...previous.items, ...nextPage.items],
						nextCursor: nextPage.nextCursor
					} : nextPage);
				} catch {
					if (!abort.signal.aborted) setError(true);
				} finally {
					if (!abort.signal.aborted) {
						setLoading(false);
						setLoadingMore(false);
					}
				}
			}, [connection]);
			(0, react.useEffect)(() => {
				load(direction);
				return () => {
					controller.current?.abort();
					detailController.current?.abort();
				};
			}, [direction, load]);
			function closeDetail() {
				detailController.current?.abort();
				setSelectedId(void 0);
				setDetails(void 0);
				setDetailLoading(false);
				setDetailError(false);
			}
			const openMessage = (0, react.useCallback)(async (id) => {
				detailController.current?.abort();
				const abort = new AbortController();
				detailController.current = abort;
				setSelectedId(id);
				setDetails(void 0);
				setDetailLoading(true);
				setDetailError(false);
				try {
					const result = await connection.rpc.call("/api", "dsh-weixin/message-history", { id }, abort.signal);
					if (abort.signal.aborted) return;
					if (!result.ok || !isDetails(result.value) || result.value.message.id !== id) {
						setDetailError(true);
						return;
					}
					setDetails(result.value);
				} catch {
					if (!abort.signal.aborted) setDetailError(true);
				} finally {
					if (!abort.signal.aborted) setDetailLoading(false);
				}
			}, [connection]);
			const active = details?.message;
			const show = (value) => (t("historyTab") === "消息记录" ? historyLabelsZh[value] : historyLabelsEn[value]) ?? value;
			const directionLabel = (value) => t(value === "inbound" ? "historyInboundLabel" : "historyOutboundLabel");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "dshwx-history",
				"aria-labelledby": titleId,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
        .dshwx-history { --wh-ink: var(--dsw-alias-label-primary, #161a23); --wh-muted: var(--dsw-alias-label-secondary, #5c6576); --wh-line: var(--dsw-alias-border-l2, #e4e8f0); --wh-paper: var(--dsw-alias-card-fill, #fff); --wh-blue: #315ee8; --wh-soft: #eff4ff; color: var(--wh-ink); container-type:inline-size; }
        .dshwx-history * { box-sizing: border-box; }
        .dshwx-history-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; margin: 24px 0 16px; }
        .dshwx-history h2 { margin:0; font-size:20px; line-height:1.3; font-weight:650; }
        .dshwx-history-controls { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:14px; }
        .dshwx-history-filters { display:flex; gap:4px; padding:3px; border-radius:10px; background:var(--dsw-alias-fill-secondary, #f3f5f8); }
        .dshwx-history button { color:inherit; font:inherit; cursor:pointer; }
        .dshwx-history-filter,.dshwx-history-refresh,.dshwx-history-back,.dshwx-history-more { min-height:34px; border:0; border-radius:8px; background:transparent; padding:7px 11px; font-size:13px; }
        .dshwx-history-filter[aria-pressed="true"] { color:var(--wh-blue); background:var(--wh-paper); box-shadow:0 1px 3px #18264618; font-weight:600; }
        .dshwx-history-refresh,.dshwx-history-back,.dshwx-history-more { border:1px solid var(--wh-line); background:var(--wh-paper); }
        .dshwx-history-back { display:none; }
        .dshwx-history button:hover:not(:disabled) { color:var(--wh-blue); }
        .dshwx-history button:focus-visible { outline:2px solid var(--wh-blue); outline-offset:2px; }
        .dshwx-history button:disabled { opacity:.55; cursor:wait; }
        .dshwx-history-layout { display:grid; grid-template-columns:minmax(230px, .84fr) minmax(0, 1.45fr); gap:14px; min-height:420px; }
        .dshwx-history-list,.dshwx-history-detail { min-width:0; border:1px solid var(--wh-line); border-radius:12px; background:var(--wh-paper); }
        .dshwx-history-list { overflow:hidden; }
        .dshwx-history-list-items { max-height: min(68vh, 680px); overflow:auto; }
        .dshwx-history-item { display:block; width:100%; border:0; border-bottom:1px solid var(--wh-line); padding:12px 14px; text-align:left; background:transparent; }
        .dshwx-history-item[aria-current="true"] { background:var(--wh-soft); box-shadow:inset 3px 0 var(--wh-blue); }
        .dshwx-history-item-top { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:6px; font-size:12px; color:var(--wh-muted); }
        .dshwx-history-item-peer { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--wh-ink); font-weight:600; }
        .dshwx-history-badge { flex:none; color:var(--wh-blue); }
        .dshwx-history-preview { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; min-height:20px; color:var(--wh-muted); font-size:13px; line-height:1.5; overflow-wrap:anywhere; }
        .dshwx-history-state { padding:22px 16px; color:var(--wh-muted); text-align:center; font-size:13px; }
        .dshwx-history-detail { padding:18px 20px; }
        .dshwx-history-detail-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding-bottom:14px; border-bottom:1px solid var(--wh-line); }
        .dshwx-history-detail-head h3 { margin:0; font-size:15px; }
        .dshwx-history-meta { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px 20px; padding:16px 0; margin:0; }
        .dshwx-history-meta div { min-width:0; }
        .dshwx-history-meta dt,.dshwx-history-section-label { margin-bottom:5px; color:var(--wh-muted); font-size:11px; font-weight:600; letter-spacing:.02em; }
        .dshwx-history-meta dd { margin:0; overflow-wrap:anywhere; font-size:13px; }
        .dshwx-history-section { padding-top:14px; border-top:1px solid var(--wh-line); }
        .dshwx-history-content { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; font-size:13px; line-height:1.65; }
        .dshwx-history-attachments { display:grid; gap:6px; padding:0; margin:0; list-style:none; }
        .dshwx-history-attachments li { padding:8px 10px; border-radius:7px; background:var(--dsw-alias-fill-secondary, #f5f6f8); font-size:12px; overflow-wrap:anywhere; }
        .dshwx-history-related { display:flex; flex-wrap:wrap; gap:7px; }
        .dshwx-history-related button { border:1px solid var(--wh-line); border-radius:7px; padding:6px 9px; color:var(--wh-blue); background:var(--wh-paper); font-size:12px; }
        .dshwx-history-more-wrap { padding:10px; text-align:center; }
        @container (max-width:620px) { .dshwx-history-layout { grid-template-columns:minmax(0,1fr); min-height:0; } .dshwx-history-layout[data-mobile-detail="true"] .dshwx-history-list { display:none; } .dshwx-history-layout[data-mobile-detail="false"] .dshwx-history-detail { display:none; } .dshwx-history-list-items { max-height:58vh; } .dshwx-history-head { margin-top:18px; } .dshwx-history-back { display:inline-block; } }
        @container (max-width:390px) { .dshwx-history-controls { align-items:flex-start; flex-direction:column; } .dshwx-history-meta { grid-template-columns:1fr; gap:11px; } .dshwx-history-detail { padding:15px; } }
      ` }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dshwx-history-head",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
							id: titleId,
							children: t("historyTitle")
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dshwx-history-controls",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dshwx-history-filters",
							role: "group",
							"aria-label": t("historyDirection"),
							children: [
								"all",
								"inbound",
								"outbound"
							].map((value) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								className: "dshwx-history-filter",
								type: "button",
								"aria-pressed": direction === value,
								onClick: () => {
									setDirection(value);
									closeDetail();
								},
								children: t(value === "all" ? "historyAll" : value === "inbound" ? "historyInbound" : "historyOutbound")
							}, value))
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							className: "dshwx-history-refresh",
							type: "button",
							disabled: loading,
							onClick: () => {
								closeDetail();
								load(direction);
							},
							children: loading ? t("historyLoading") : t("historyRefresh")
						})]
					}),
					error && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
						className: "dshwx-history-state",
						role: "alert",
						children: [
							t("historyLoadError"),
							" ",
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dshwx-history-more",
								onClick: () => void load(direction),
								children: t("historyRefresh")
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dshwx-history-layout",
						"data-mobile-detail": selectedId ? "true" : "false",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("nav", {
							className: "dshwx-history-list",
							"aria-label": t("historyTitle"),
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dshwx-history-list-items",
								"aria-live": "polite",
								children: loading ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dshwx-history-state",
									role: "status",
									children: t("historyLoading")
								}) : page.items.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "dshwx-history-state",
									children: t("historyEmpty")
								}) : page.items.map((item) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
									className: "dshwx-history-item",
									type: "button",
									"aria-current": selectedId === item.id ? "true" : void 0,
									onClick: () => void openMessage(item.id),
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "dshwx-history-item-top",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dshwx-history-item-peer",
												children: show(item.source)
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("time", {
												dateTime: new Date(item.at).toISOString(),
												children: formatListTime(item.at)
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "dshwx-history-item-top",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "dshwx-history-badge",
												children: directionLabel(item.direction)
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: show(item.status) })]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "dshwx-history-preview",
											children: item.text || (item.attachments.length ? item.attachments.join("、") : t("historyNotRecorded"))
										})
									]
								}, item.id))
							}), !loading && page.nextCursor && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dshwx-history-more-wrap",
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									className: "dshwx-history-more",
									type: "button",
									disabled: loadingMore,
									onClick: () => void load(direction, page.nextCursor),
									children: loadingMore ? t("historyLoading") : t("historyLoadMore")
								})
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("article", {
							className: "dshwx-history-detail",
							"aria-live": "polite",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dshwx-history-detail-head",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: active ? `${directionLabel(active.direction)} · ${formatDateTime(active.at)}` : t("historyTitle") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									className: "dshwx-history-back",
									type: "button",
									onClick: closeDetail,
									children: t("historyBack")
								})]
							}), detailLoading ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dshwx-history-state",
								role: "status",
								children: t("historyDetailLoading")
							}) : detailError ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dshwx-history-state",
								role: "alert",
								children: [
									t("historyDetailError"),
									" ",
									selectedId && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dshwx-history-more",
										onClick: () => void openMessage(selectedId),
										children: t("historyRefresh")
									})
								]
							}) : active ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("dl", {
									className: "dshwx-history-meta",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
											label: t("historySource"),
											value: show(active.source)
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
											label: t("historyPeer"),
											value: active.peer
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
											label: t("historyStatus"),
											value: show(active.status)
										}),
										active.requestId && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
											label: t("historyRequest"),
											value: active.requestId
										})
									]
								}),
								(active.text || !active.attachments.length) && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
									className: "dshwx-history-section",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dshwx-history-section-label",
										children: t("historyContent")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: "dshwx-history-content",
										children: active.text || t("historyNotRecorded")
									})]
								}),
								active.attachments.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
									className: "dshwx-history-section",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dshwx-history-section-label",
										children: t("historyAttachments")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
										className: "dshwx-history-attachments",
										children: active.attachments.map((name, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: name }, `${name}-${index}`))
									})]
								}),
								active.route && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
									className: "dshwx-history-section",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dshwx-history-section-label",
										children: t("historyRouting")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("dl", {
										className: "dshwx-history-meta",
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
												label: t("historyDecision"),
												value: show(active.route.decision)
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
												label: t("historyStrategy"),
												value: show(active.route.strategy)
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
												label: t("historyOutcome"),
												value: show(active.route.outcome)
											}),
											active.route.capability && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
												label: t("historyCapability"),
												value: active.route.capability
											}),
											active.route.conversationId && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
												label: t("historyConversation"),
												value: active.route.conversationId
											}),
											active.route.requestId && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Meta, {
												label: t("historyRequest"),
												value: active.route.requestId
											})
										]
									})]
								}),
								details && details.related.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
									className: "dshwx-history-section",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dshwx-history-section-label",
										children: t("historyRelated")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dshwx-history-related",
										children: details.related.map((item) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
											type: "button",
											onClick: () => void openMessage(item.id),
											children: [
												directionLabel(item.direction),
												" · ",
												formatTime(item.at),
												" · ",
												show(item.source)
											]
										}, item.id))
									})]
								})
							] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dshwx-history-state",
								children: t("historyChoose")
							})]
						})]
					})
				]
			});
		}
		const historyLabelsZh = {
			accepted: "微信接口已接受",
			received: "已收到",
			in_flight: "发送中",
			queued: "已入队",
			partial: "部分发送",
			blocked: "未发送",
			unknown: "状态未知",
			handled: "已处理",
			selected: "已选中",
			rejected: "未投递",
			unavailable: "分派失败",
			default: "交给 ClawBot",
			invoke: "新开业务会话",
			continue: "续接业务会话",
			clarify: "发起澄清",
			confirm: "确认澄清选项",
			repeatClarification: "继续澄清",
			catalog: "展示能力",
			failed: "分派失败",
			approval: "处理审批回复",
			roleCommand: "处理角色指令",
			model: "SuperAgent 模型",
			control: "通道指令",
			contact: "联系人私聊",
			fallback: "ClawBot 会话",
			scope: "通道范围",
			exact: "明确匹配",
			media: "媒体消息",
			choice: "选项确认",
			legacy: "历史记录",
			acked: "业务已确认",
			delivered: "已投递",
			pending: "待领取",
			leased: "已领取",
			expired: "已过期",
			revoked: "授权已撤回"
		};
		const historyLabelsEn = {
			accepted: "Accepted by Weixin",
			received: "Received",
			in_flight: "Sending",
			queued: "Queued",
			partial: "Partially sent",
			blocked: "Not sent",
			unknown: "Unknown",
			handled: "Handled",
			selected: "Selected",
			rejected: "Not delivered",
			unavailable: "Routing unavailable",
			default: "ClawBot conversation",
			invoke: "New business conversation",
			continue: "Resume conversation",
			clarify: "Ask for clarification",
			confirm: "Confirm selection",
			repeatClarification: "Repeat clarification",
			catalog: "List capabilities",
			failed: "Routing failed",
			approval: "Handle approval reply",
			roleCommand: "Handle role command",
			model: "SuperAgent model",
			control: "Channel command",
			contact: "Contact chat",
			fallback: "ClawBot conversation",
			scope: "Channel scope",
			exact: "Exact match",
			media: "Media message",
			choice: "Option selected",
			legacy: "Previous record",
			acked: "Acknowledged",
			delivered: "Delivered",
			pending: "Pending",
			leased: "Claimed",
			expired: "Expired",
			revoked: "Access revoked"
		};
		function Meta({ label, value }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: label }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: value || "—" })] });
		}
		function formatListTime(value) {
			const date = new Date(value);
			return new Intl.DateTimeFormat(void 0, {
				month: "short",
				day: "numeric",
				hour: "2-digit",
				minute: "2-digit"
			}).format(date);
		}
		function formatTime(value) {
			const date = new Date(value);
			return Number.isNaN(date.valueOf()) ? "—" : new Intl.DateTimeFormat(void 0, {
				hour: "2-digit",
				minute: "2-digit"
			}).format(date);
		}
		function formatDateTime(value) {
			const date = new Date(value);
			return Number.isNaN(date.valueOf()) ? "—" : new Intl.DateTimeFormat(void 0, {
				year: "numeric",
				month: "short",
				day: "numeric",
				hour: "2-digit",
				minute: "2-digit"
			}).format(date);
		}
		function isEntry(value) {
			if (typeof value !== "object" || value === null) return false;
			const item = value;
			return typeof item.id === "string" && (item.direction === "inbound" || item.direction === "outbound") && typeof item.source === "string" && typeof item.peer === "string" && typeof item.status === "string" && typeof item.at === "number" && Array.isArray(item.attachments) && item.attachments.every((name) => typeof name === "string");
		}
		function isPage(value) {
			return typeof value === "object" && value !== null && Array.isArray(value.items) && value.items.every(isEntry) && (value.nextCursor === void 0 || typeof value.nextCursor === "string");
		}
		function isDetails(value) {
			if (typeof value !== "object" || value === null) return false;
			const candidate = value;
			return isEntry(candidate.message) && Array.isArray(candidate.related) && candidate.related.every(isEntry);
		}
		// src/client.tsx
		const NS = "weixin";
		const PANEL_ID = "weixin";
		const REFRESH_INTERVAL_MS = 2e3;
		const PAGE_TABS = ["connection", "history"];
		const VALID_STATES = /* @__PURE__ */ new Set([
			"disconnected",
			"starting",
			"waiting",
			"scanned",
			"need-verification",
			"connected",
			"error"
		]);
		const en = {
			title: "Weixin ClawBot",
			connectTitle: "Scan to connect Weixin ClawBot",
			connectionTab: "Connection",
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
			historyTab: "Message history",
			historyTitle: "Message history",
			historyAll: "All",
			historyInbound: "Received",
			historyOutbound: "Sent",
			historyRefresh: "Refresh",
			historyLoading: "Loading messages…",
			historyEmpty: "No messages recorded yet.",
			historyLoadMore: "Load older messages",
			historyLoadError: "Could not load message history. Try again.",
			historyDetailLoading: "Loading message…",
			historyDetailError: "Could not load this message.",
			historyNotRecorded: "Content was not recorded.",
			historyChoose: "Select a message to inspect its content and route.",
			historyBack: "Back to messages",
			historyDirection: "Direction",
			historySource: "Source",
			historyPeer: "Peer",
			historyStatus: "Delivery",
			historyContent: "Content",
			historyAttachments: "Attachments",
			historyRouting: "Routing",
			historyDecision: "Decision",
			historyStrategy: "Strategy",
			historyOutcome: "Outcome",
			historyCapability: "Capability",
			historyConversation: "Session",
			historyRequest: "Request ID",
			historyRelated: "Related messages",
			historyInboundLabel: "Received",
			historyOutboundLabel: "Sent"
		};
		const zh = {
			title: "微信 ClawBot",
			connectTitle: "扫码绑定 微信 ClawBot",
			connectionTab: "连接",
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
			historyTab: "消息记录",
			historyTitle: "消息记录",
			historyAll: "全部",
			historyInbound: "收到",
			historyOutbound: "发出",
			historyRefresh: "刷新",
			historyLoading: "正在加载消息…",
			historyEmpty: "暂无消息记录。",
			historyLoadMore: "加载更早消息",
			historyLoadError: "无法加载消息记录，请重试。",
			historyDetailLoading: "正在加载消息…",
			historyDetailError: "无法读取这条消息。",
			historyNotRecorded: "正文未记录。",
			historyChoose: "选择一条消息，查看内容和路由信息。",
			historyBack: "返回消息列表",
			historyDirection: "方向",
			historySource: "来源",
			historyPeer: "会话对象",
			historyStatus: "投递状态",
			historyContent: "内容",
			historyAttachments: "附件",
			historyRouting: "路由信息",
			historyDecision: "决策",
			historyStrategy: "策略",
			historyOutcome: "结果",
			historyCapability: "能力",
			historyConversation: "会话",
			historyRequest: "请求 ID",
			historyRelated: "关联消息",
			historyInboundLabel: "收到",
			historyOutboundLabel: "发出"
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
		/** Keep the binding flow and message history in separate views. */
		function WeixinPanel({ t, connection }) {
			const titleId = (0, react.useId)();
			const titleRef = (0, react.useRef)(null);
			const pageTabs = (0, react.useRef)({});
			const [activeTab, setActiveTab] = (0, react.useState)("connection");
			const [status, setStatus] = (0, react.useState)({ state: "disconnected" });
			const [statusLoaded, setStatusLoaded] = (0, react.useState)(false);
			const bound = statusLoaded && (status.state === "connected" || status.hasCredential === true);
			const [verificationCode, setVerificationCode] = (0, react.useState)("");
			const [pending, setPending] = (0, react.useState)(null);
			const [requestError, setRequestError] = (0, react.useState)(null);
			const [statusError, setStatusError] = (0, react.useState)(null);
			const [confirmingDisconnect, setConfirmingDisconnect] = (0, react.useState)(false);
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
					if (activeTab === "connection") (confirmingDisconnect ? confirmButtonRef : disconnectButtonRef).current?.focus();
					previousConfirmRef.current = confirmingDisconnect;
				}
			}, [activeTab, confirmingDisconnect]);
			(0, react.useEffect)(() => {
				if (!bound && status.state === "disconnected" && pending === null && startAfterUnlinkRef.current) {
					startAfterUnlinkRef.current = false;
					autoStartAttemptedRef.current = true;
					if (activeTab === "connection") titleRef.current?.focus();
					call("start");
				}
			}, [
				activeTab,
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
			function selectTab(tab, focus = false) {
				setActiveTab(tab);
				if (focus) pageTabs.current[tab]?.focus();
			}
			function onTabKeyDown(event, tab) {
				let next;
				if (event.key === "Home") next = PAGE_TABS[0];
				else if (event.key === "End") next = PAGE_TABS[PAGE_TABS.length - 1];
				else if (event.key === "ArrowLeft" || event.key === "ArrowRight") next = PAGE_TABS[(PAGE_TABS.indexOf(tab) + (event.key === "ArrowRight" ? 1 : -1) + PAGE_TABS.length) % PAGE_TABS.length];
				else return;
				event.preventDefault();
				selectTab(next, true);
			}
			const visibleState = !statusLoaded || pending === "start" || pending === "refresh" ? "starting" : status.state;
			const statusLabel = statusLoaded ? t(visibleState === "need-verification" ? "needVerification" : visibleState) : t("statusChecking");
			const activeLogin = [
				"starting",
				"waiting",
				"scanned",
				"need-verification"
			].includes(visibleState);
			const qr = safeQrDataUrl(status.qr);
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
          max-width: 900px;
          margin: 0 auto;
          color: var(--dsw-alias-label-primary, #1f2329);
          font-family: var(--dsw-font-family);
          font-size: 14px;
          line-height: 1.6;
          overflow-wrap: anywhere;
        }
        .dsh-weixin-panel .dsh-weixin-page h1 {
          margin: 0 0 18px;
          font-size: 24px;
          line-height: 1.4;
          font-weight: 600;
          text-wrap: balance;
        }
        .dsh-weixin-panel .dsh-weixin-page-tabs {
          display: flex;
          gap: 18px;
          padding: 0 0 1px;
          border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          margin-bottom: 22px;
        }
        .dsh-weixin-panel .dsh-weixin-page-tab {
          position: relative;
          min-width: 44px;
          min-height: 44px;
          padding: 8px 4px;
          border: 0;
          border-radius: 5px;
          background: transparent;
          color: var(--dsw-alias-label-secondary, #616872);
          font: inherit;
          cursor: pointer;
        }
        .dsh-weixin-panel .dsh-weixin-page-tab[aria-selected="true"] {
          color: var(--dsw-alias-label-primary, #1f2329);
          font-weight: 600;
        }
        .dsh-weixin-panel .dsh-weixin-page-tab:hover {
          color: var(--dsw-alias-label-primary, #1f2329);
        }
        .dsh-weixin-panel .dsh-weixin-page-tab[aria-selected="true"]::after {
          position: absolute;
          inset: auto 0 -2px;
          height: 2px;
          border-radius: 2px 2px 0 0;
          background: var(--dsw-alias-state-business-primary, #4d6bfe);
          content: '';
        }
        .dsh-weixin-panel .dsh-weixin-page-tab:focus-visible,
        .dsh-weixin-panel .dsh-weixin-page-tabpanel:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, #4d6bfe);
          outline-offset: 2px;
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
          max-width: 430px;
          margin: 20px auto 0;
        }
        .dsh-weixin-panel .dsh-weixin-actions { display: flex; justify-content: center; width: 100%; }
        .dsh-weixin-panel .dsh-weixin-bind-flow h2 {
          margin: 0;
          font-size: 20px;
          line-height: 1.4;
          text-align: center;
        }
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
        .dsh-weixin-panel .dsh-weixin-connection-details {
          max-width: 640px;
          border: 1px solid var(--dsw-alias-border-l2, #e5e7eb);
          border-radius: 12px;
          padding: 0 18px;
        }
        .dsh-weixin-panel .dsh-weixin-account-meta { margin: 0; }
        .dsh-weixin-panel .dsh-weixin-account-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 4px 16px;
          padding: 15px 0;
        }
        .dsh-weixin-panel .dsh-weixin-account-row + .dsh-weixin-account-row,
        .dsh-weixin-panel .dsh-weixin-account-actions { border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
        .dsh-weixin-panel .dsh-weixin-account-row dt {
          color: var(--dsw-alias-label-secondary, #616872);
        }
        .dsh-weixin-panel .dsh-weixin-account-row dd { margin: 0; min-width: 0; }
        .dsh-weixin-panel .dsh-weixin-account-actions { padding: 8px 0; }
        .dsh-weixin-panel .dsh-weixin-account-status { display: inline-flex; align-items: center; gap: 7px; }
        .dsh-weixin-panel .dsh-weixin-status-dot {
          flex: none;
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: var(--dsw-alias-state-success-primary, #238853);
        }
        .dsh-weixin-panel .dsh-weixin-status-dot-error { background: var(--dsw-alias-state-error-primary, #c62828); }
        .dsh-weixin-panel .dsh-weixin-account-id { overflow-wrap: anywhere; }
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
          .dsh-weixin-panel .dsh-weixin-verify input::placeholder { font-size: 13px; }
        }
      ` }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
					className: "dsh-weixin-page",
					"aria-labelledby": titleId,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h1", {
							id: titleId,
							children: t("title")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dsh-weixin-page-tabs",
							role: "tablist",
							"aria-label": t("title"),
							children: PAGE_TABS.map((tab) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								ref: (node) => {
									if (node) pageTabs.current[tab] = node;
									else delete pageTabs.current[tab];
								},
								id: `${titleId}-tab-${tab}`,
								className: "dsh-weixin-page-tab",
								type: "button",
								role: "tab",
								"aria-controls": `${titleId}-panel-${tab}`,
								"aria-selected": activeTab === tab,
								tabIndex: activeTab === tab ? 0 : -1,
								onClick: () => selectTab(tab),
								onKeyDown: (event) => onTabKeyDown(event, tab),
								children: t(tab === "connection" ? "connectionTab" : "historyTab")
							}, tab))
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							id: `${titleId}-panel-connection`,
							className: "dsh-weixin-page-tabpanel",
							role: "tabpanel",
							"aria-labelledby": `${titleId}-tab-connection`,
							tabIndex: 0,
							hidden: activeTab !== "connection",
							children: bound ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dsh-weixin-connection-details",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("dl", {
										className: "dsh-weixin-account-meta",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dsh-weixin-account-row",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("status") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
												className: "dsh-weixin-account-status",
												role: "status",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: `dsh-weixin-status-dot${status.state === "error" ? " dsh-weixin-status-dot-error" : ""}`,
													"aria-hidden": "true"
												}), statusLabel]
											}) })]
										}), status.botId && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "dsh-weixin-account-row",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("botId") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", {
												className: "dsh-weixin-account-id",
												children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("code", { children: status.botId })
											})]
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dsh-weixin-account-actions",
										children: !confirmingDisconnect ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											ref: disconnectButtonRef,
											className: "dsh-weixin-button dsh-weixin-button-quiet",
											type: "button",
											disabled: pending !== null,
											onClick: () => setConfirmingDisconnect(true),
											children: t("disconnect")
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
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
										})
									})]
								}),
								status.state === "connected" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ChannelAccessPanel, { connection }),
								(requestError || statusError || status.error) && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "dsh-weixin-error",
									role: "alert",
									children: requestError ?? statusError ?? status.error
								})
							] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dsh-weixin-bind-flow",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
										ref: titleRef,
										tabIndex: -1,
										children: t("connectTitle")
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
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							id: `${titleId}-panel-history`,
							className: "dsh-weixin-page-tabpanel",
							role: "tabpanel",
							"aria-labelledby": `${titleId}-tab-history`,
							tabIndex: 0,
							hidden: activeTab !== "history",
							children: activeTab === "history" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MessageHistoryPanel, {
								connection,
								t
							})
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
				...typeof candidate.activeRoleId === "string" ? { activeRoleId: candidate.activeRoleId } : {},
				...candidate.hasCredential === true ? { hasCredential: true } : {}
			};
		}
		/** Surface only short Chinese errors supplied by the Host. */
		function safeRpcError(value, fallback) {
			if (typeof value !== "string" || value.length > 300 || !/[\u3400-\u9fff]/u.test(value)) return fallback;
			return value;
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map