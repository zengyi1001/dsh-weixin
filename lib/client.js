window.__ModuleLoader__.load({
	id: "dsh-weixin",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/business-history-panel.tsx
		function isDateTime(value) {
			return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 864e13;
		}
		function isMessageHistoryEntry(value) {
			if (typeof value !== "object" || value === null) return false;
			const item = value;
			return typeof item.id === "string" && (item.direction === "inbound" || item.direction === "outbound") && typeof item.source === "string" && typeof item.peer === "string" && typeof item.status === "string" && isDateTime(item.at) && Array.isArray(item.attachments) && item.attachments.every((name) => typeof name === "string");
		}
		function isHistoryPage(value, isItem) {
			if (typeof value !== "object" || value === null) return false;
			const page = value;
			return Array.isArray(page.items) && page.items.every(isItem) && (page.nextCursor === void 0 || typeof page.nextCursor === "string");
		}
		function isMessageHistoryPage(value) {
			return isHistoryPage(value, isMessageHistoryEntry);
		}
		// src/message-history-panel.tsx
		const emptyPage = { items: [] };
		/** A compact, timestamped message stream with a route and content inspector. */
		function MessageHistoryPanel({ connection, t, accountId }) {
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
			const historyRef = (0, react.useRef)(null);
			const controller = (0, react.useRef)();
			const detailController = (0, react.useRef)();
			const detailOpener = (0, react.useRef)(null);
			const detailBack = (0, react.useRef)(null);
			const load = (0, react.useCallback)(async (filter, before) => {
				const append = Boolean(before);
				controller.current?.abort();
				const abort = new AbortController();
				controller.current = abort;
				if (append) setLoadingMore(true);
				else {
					setLoading(true);
					setLoadingMore(false);
					setError(false);
					setPage(emptyPage);
				}
				try {
					const body = {};
					if (accountId) body.accountId = accountId;
					if (filter !== "all") body.direction = filter;
					if (before) body.before = before;
					const result = await connection.rpc.call("/api", "dsh-weixin/message-history", body, abort.signal);
					if (abort.signal.aborted) return;
					if (!result.ok || !isMessageHistoryPage(result.value)) {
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
			}, [connection, accountId]);
			(0, react.useEffect)(() => {
				load(direction);
				return () => {
					controller.current?.abort();
					detailController.current?.abort();
				};
			}, [direction, load]);
			function closeDetail(restoreFocus = true) {
				detailController.current?.abort();
				setSelectedId(void 0);
				setDetails(void 0);
				setDetailLoading(false);
				setDetailError(false);
				const opener = detailOpener.current;
				detailOpener.current = null;
				if (restoreFocus && opener) requestAnimationFrame(() => {
					if (opener.isConnected) opener.focus();
				});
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
					const result = await connection.rpc.call("/api", "dsh-weixin/message-history", {
						id,
						...accountId ? { accountId } : {}
					}, abort.signal);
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
			}, [connection, accountId]);
			const active = details?.message;
			(0, react.useEffect)(() => {
				if (selectedId && (historyRef.current?.getBoundingClientRect().width ?? Infinity) <= 620) detailBack.current?.focus();
			}, [selectedId]);
			const show = (value) => (t("historyTab") === "消息记录" ? historyLabelsZh[value] : historyLabelsEn[value]) ?? value;
			const directionLabel = (value) => t(value === "inbound" ? "historyInboundLabel" : "historyOutboundLabel");
			const renderMessage = (item) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
				className: "dshwx-history-item",
				type: "button",
				"aria-current": selectedId === item.id ? "true" : void 0,
				onClick: (event) => {
					detailOpener.current = event.currentTarget;
					openMessage(item.id);
				},
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: "dshwx-history-item-top",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dshwx-history-item-peer",
						children: show(item.source)
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("time", {
						dateTime: new Date(item.at).toISOString(),
						children: formatListTime(item.at)
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "dshwx-history-preview",
					children: item.text || (item.attachments.length ? item.attachments.join("、") : t("historyNotRecorded"))
				})]
			}, item.id);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				ref: historyRef,
				className: "dshwx-history",
				"aria-labelledby": titleId,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
        .dshwx-history { --wh-ink: var(--wx-ink, #0f172a); --wh-muted: var(--wx-ink-3, #64748b); --wh-line: var(--wx-border, #e2e8f0); --wh-paper: var(--wx-card, #fff); --wh-blue: var(--wx-brand, #2563eb); --wh-soft: var(--wx-active, rgba(37, 99, 235, 0.08)); color: var(--wh-ink); container-type:inline-size; }
        .dshwx-history * { box-sizing: border-box; }
        .dshwx-history-head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; margin: 0 0 12px; }
        .dshwx-history h2 { margin:0; font-size:13px; line-height:1.3; font-weight:600; color: var(--wh-muted); }
        .dshwx-history-controls { display:flex; align-items:center; gap:10px; }
        .dshwx-history-direction { display:flex; align-items:center; gap:8px; color:var(--wh-muted); font-size:12px; }
        .dshwx-history-direction select { min-height:36px; min-width:110px; padding:6px 10px; border:1px solid var(--wh-line); border-radius:7px; background:transparent; color:var(--wh-ink); font:inherit; font-size:13px; }
        .dshwx-history-direction select:focus-visible { outline:2px solid var(--wh-blue); outline-offset:2px; }
        .dshwx-history button { color:inherit; font:inherit; cursor:pointer; }
        .dshwx-history-refresh,.dshwx-history-back,.dshwx-history-more { min-height:34px; border:0; border-radius:8px; background:transparent; padding:7px 11px; font-size:13px; }
        .dshwx-history-refresh,.dshwx-history-back,.dshwx-history-more { border:1px solid var(--wh-line); background:var(--wh-paper); }
        .dshwx-history-back { display:none; }
        .dshwx-history [hidden] { display:none !important; }
        .dshwx-history button:hover:not(:disabled) { color:var(--wh-blue); }
        .dshwx-history button:focus-visible { outline:2px solid var(--wh-blue); outline-offset:2px; }
        .dshwx-history button:disabled { opacity:.55; cursor:wait; }
        .dshwx-history-layout { display:grid; grid-template-columns:minmax(220px, .85fr) minmax(0, 1.4fr); border-top:1px solid var(--wh-line); }
        .dshwx-history-layout[data-has-detail="false"] { grid-template-columns:minmax(0, 1fr); }
        .dshwx-history-list,.dshwx-history-detail { min-width:0; }
        .dshwx-history-list { overflow:hidden; }
        .dshwx-history-list-items { max-height: min(68vh, 680px); overflow:auto; }
        .dshwx-history-item { display:block; width:100%; border:0; border-bottom:1px solid var(--wh-line); padding:12px 14px; text-align:left; background:transparent; }
        .dshwx-history-item[aria-current="true"] { background:var(--wh-soft); box-shadow:inset 3px 0 var(--wh-blue); }
        .dshwx-history-item-top { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:6px; font-size:12px; color:var(--wh-muted); }
        .dshwx-history-item-peer { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--wh-ink); font-size:13px; font-weight:600; }
        .dshwx-history-item-top time { flex:none; white-space:nowrap; }
        .dshwx-history-preview { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; color:var(--wx-ink-2, var(--wh-ink)); font-size:13px; line-height:1.5; overflow-wrap:anywhere; }
        .dshwx-history-state { padding:22px 16px; color:var(--wh-muted); text-align:center; font-size:13px; }
        .dshwx-history-detail { padding:14px 0 14px 18px; border-inline-start:1px solid var(--wh-line); }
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
        @container (max-width:620px) { .dshwx-history-layout { grid-template-columns:minmax(0,1fr); min-height:0; } .dshwx-history-layout[data-mobile-detail="true"] .dshwx-history-list { display:none; } .dshwx-history-layout[data-mobile-detail="false"] .dshwx-history-detail { display:none; } .dshwx-history-list-items { max-height:58vh; } .dshwx-history-detail { padding-inline-start:0; border-inline-start:0; } .dshwx-history-back { display:inline-block; } }
        @container (max-width:390px) { .dshwx-history-controls { align-items:flex-start; flex-direction:column; } .dshwx-history-meta { grid-template-columns:1fr; gap:11px; } .dshwx-history-detail { padding:15px; } }
      ` }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dshwx-history-head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
							id: titleId,
							children: t("historyTitle")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dshwx-history-controls",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
								className: "dshwx-history-direction",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("historyDirection") }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
									value: direction,
									onChange: (event) => {
										closeDetail(false);
										setDirection(event.currentTarget.value);
									},
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "all",
											children: t("historyAll")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "inbound",
											children: t("historyInbound")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "outbound",
											children: t("historyOutbound")
										})
									]
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								className: "dshwx-history-refresh",
								type: "button",
								disabled: loading,
								onClick: () => {
									closeDetail(false);
									load(direction);
								},
								children: loading ? t("historyLoading") : t("historyRefresh")
							})]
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
						"data-has-detail": selectedId ? "true" : "false",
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
								}) : page.items.map(renderMessage)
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
						}), selectedId && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("article", {
							className: "dshwx-history-detail",
							"aria-live": "polite",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dshwx-history-detail-head",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: active ? `${directionLabel(active.direction)} · ${formatDateTime(active.at)}` : t("historyTitle") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									className: "dshwx-history-back",
									type: "button",
									ref: detailBack,
									onClick: () => closeDetail(),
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
			clarifyNewRequest: "澄清新请求",
			catalog: "展示能力",
			unmatchedBusiness: "无合适的业务插件",
			failed: "分派失败",
			approval: "处理审批回复",
			roleCommand: "处理角色指令",
			model: "SuperAgent 模型",
			control: "通道指令",
			exclusive: "独占授权直投",
			agent: "由 DSH Agent 处理",
			contact: "联系人私聊",
			fallback: "ClawBot 会话",
			scope: "通道范围",
			exact: "明确匹配",
			media: "媒体消息",
			choice: "选项确认",
			inbox: "插件收件箱",
			legacy: "历史记录",
			acked: "业务已确认",
			delivered: "已投递",
			pending: "待领取",
			leased: "已领取",
			expired: "已过期",
			revoked: "授权已撤回"
		};
		const historyLabelsEn = {
			inbox: "Plugin inbox",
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
			clarifyNewRequest: "Clarify a new request",
			catalog: "List capabilities",
			unmatchedBusiness: "No matching business plugin",
			failed: "Routing failed",
			approval: "Handle approval reply",
			roleCommand: "Handle role command",
			model: "SuperAgent model",
			control: "Channel command",
			agent: "Handled by DSH Agent",
			contact: "Contact chat",
			fallback: "ClawBot conversation",
			exclusive: "Exclusive delivery",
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
		function isDetails(value) {
			if (typeof value !== "object" || value === null) return false;
			const candidate = value;
			return isMessageHistoryEntry(candidate.message) && Array.isArray(candidate.related) && candidate.related.every(isMessageHistoryEntry);
		}
		// src/users-panel.tsx
		const BIND_POLL_MS = 1500;
		function draftFromAccount(account) {
			return {
				label: account.label,
				enabled: account.enabled,
				routing: { ...account.routing }
			};
		}
		function stateLabel(state) {
			switch (state) {
				case "connected": return "在线";
				case "connecting": return "连接中";
				case "expired": return "凭据过期";
				case "disabled": return "已停用";
				case "error": return "异常";
			}
		}
		function parseSavedSessionDisplay(savedTitle) {
			const raw = savedTitle?.trim();
			if (!raw) return {
				workspace: "已选会话",
				title: "未命名会话"
			};
			const sep = raw.indexOf(" · ");
			if (sep > 0) return {
				workspace: raw.slice(0, sep),
				title: raw.slice(sep + 3) || "未命名会话"
			};
			return {
				workspace: "已保存会话",
				title: raw
			};
		}
		function UsersPanel({ connection, t }) {
			const [overview, setOverview] = (0, react.useState)();
			const [selectedId, setSelectedId] = (0, react.useState)("");
			const [subTab, setSubTab] = (0, react.useState)("settings");
			const [draft, setDraft] = (0, react.useState)();
			const [sessions, setSessions] = (0, react.useState)([]);
			const [sessionQuery, setSessionQuery] = (0, react.useState)("");
			const [sessionsLoading, setSessionsLoading] = (0, react.useState)(false);
			const [verifyCode, setVerifyCode] = (0, react.useState)("");
			const [renameOpen, setRenameOpen] = (0, react.useState)(false);
			const [renameValue, setRenameValue] = (0, react.useState)("");
			const nameInputRef = (0, react.useRef)(null);
			const nameTriggerRef = (0, react.useRef)(null);
			const wasRenameOpenRef = (0, react.useRef)(false);
			const preservedDraftAfterRenameRef = (0, react.useRef)(null);
			const [sessionPickerOpen, setSessionPickerOpen] = (0, react.useState)(false);
			const [confirmDisconnect, setConfirmDisconnect] = (0, react.useState)(false);
			const [pending, setPending] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)("");
			const [notice, setNotice] = (0, react.useState)("");
			const bindDialogRef = (0, react.useRef)(null);
			const addButtonRef = (0, react.useRef)(null);
			const bindFocusReturnRef = (0, react.useRef)(null);
			const bindWasOpenRef = (0, react.useRef)(false);
			const loadOverview = (0, react.useCallback)(async (signal) => {
				const result = await connection.rpc.call("/api", "dsh-weixin/accounts", {}, signal);
				if (!result.ok || !result.value || typeof result.value !== "object") throw new Error("无法读取微信用户列表，请稍后重试。");
				const next = result.value;
				setOverview(next);
				setSelectedId((current) => {
					if (current && next.accounts.some((item) => item.accountId === current)) return current;
					return "";
				});
				return next;
			}, [connection]);
			const loadSessions = (0, react.useCallback)(async (query, signal) => {
				setSessionsLoading(true);
				try {
					const result = await connection.rpc.call("/api", "dsh-weixin/sessions", { query }, signal);
					if (result.ok && result.value && typeof result.value === "object") {
						const items = result.value.items;
						if (Array.isArray(items)) setSessions(items);
					}
				} finally {
					setSessionsLoading(false);
				}
			}, [connection]);
			(0, react.useEffect)(() => {
				const abort = new AbortController();
				setPending(true);
				setError("");
				loadOverview(abort.signal).catch((err) => {
					if (!abort.signal.aborted) setError(err instanceof Error ? err.message : "加载失败。");
				}).finally(() => {
					if (!abort.signal.aborted) setPending(false);
				});
				return () => abort.abort();
			}, [loadOverview]);
			(0, react.useEffect)(() => {
				if (!notice) return;
				const timer = window.setTimeout(() => setNotice(""), 3500);
				return () => window.clearTimeout(timer);
			}, [notice]);
			const selected = overview?.accounts.find((item) => item.accountId === selectedId);
			const selectedRevision = selected?.revision;
			(0, react.useEffect)(() => {
				if (renameOpen) {
					wasRenameOpenRef.current = true;
					nameInputRef.current?.focus();
				} else if (wasRenameOpenRef.current) {
					wasRenameOpenRef.current = false;
					nameTriggerRef.current?.focus();
				}
			}, [renameOpen]);
			(0, react.useEffect)(() => {
				if (selected) {
					const preserved = preservedDraftAfterRenameRef.current;
					if (preserved?.accountId === selected.accountId) {
						setDraft(preserved.draft);
						preservedDraftAfterRenameRef.current = null;
					} else setDraft(draftFromAccount(selected));
					setConfirmDisconnect(false);
				} else setDraft(void 0);
			}, [selectedId, selectedRevision]);
			(0, react.useEffect)(() => {
				if (draft?.routing.mode !== "pinned") return;
				const abort = new AbortController();
				const timer = setTimeout(() => {
					loadSessions(sessionQuery, abort.signal);
				}, 180);
				return () => {
					clearTimeout(timer);
					abort.abort();
				};
			}, [
				draft?.routing.mode,
				sessionQuery,
				loadSessions
			]);
			const bindState = overview?.bind.state ?? "idle";
			const bindOpen = Boolean(overview && bindState !== "idle");
			(0, react.useEffect)(() => {
				if (bindOpen) {
					bindWasOpenRef.current = true;
					bindDialogRef.current?.focus();
					return;
				}
				if (bindWasOpenRef.current) {
					bindWasOpenRef.current = false;
					const origin = bindFocusReturnRef.current;
					if (origin?.isConnected && !origin.hasAttribute("disabled")) origin.focus();
					else addButtonRef.current?.focus();
				}
			}, [bindOpen]);
			(0, react.useEffect)(() => {
				if (bindState === "idle" || bindState === "error") return;
				const abort = new AbortController();
				const timer = setInterval(() => {
					connection.rpc.call("/api", "dsh-weixin/account-bind-status", {}, abort.signal).then((res) => {
						if (!res.ok || !res.value || typeof res.value !== "object" || abort.signal.aborted) return;
						const nextBind = res.value;
						setOverview((prev) => prev ? {
							...prev,
							bind: nextBind
						} : prev);
						if (nextBind.state === "idle") loadOverview(abort.signal).catch(() => {});
					}).catch(() => {});
				}, BIND_POLL_MS);
				return () => {
					clearInterval(timer);
					abort.abort();
				};
			}, [
				bindState,
				connection,
				loadOverview
			]);
			async function startBind(accountId) {
				if (!bindOpen && document.activeElement instanceof HTMLElement) bindFocusReturnRef.current = document.activeElement;
				setError("");
				setNotice("");
				setVerifyCode("");
				const res = await connection.rpc.call("/api", "dsh-weixin/account-bind-start", accountId ? { accountId } : {});
				if (!res.ok || !res.value || typeof res.value !== "object") {
					setError("无法发起微信扫码，请稍后重试。");
					return;
				}
				setOverview((prev) => prev ? {
					...prev,
					bind: res.value
				} : prev);
			}
			async function submitVerify() {
				const code = verifyCode;
				if (!/^[0-9]{6}$/u.test(code)) {
					setError("请输入手机微信显示的 6 位数字验证码。");
					return;
				}
				setError("");
				const res = await connection.rpc.call("/api", "dsh-weixin/account-bind-verify", { code });
				if (!res.ok) {
					setError("验证码提交失败，请重试。");
					return;
				}
				setVerifyCode("");
				setOverview((prev) => prev ? {
					...prev,
					bind: res.value
				} : prev);
			}
			async function cancelBind() {
				setError("");
				const res = await connection.rpc.call("/api", "dsh-weixin/account-bind-cancel", {});
				if (res.ok && res.value) setOverview((prev) => prev ? {
					...prev,
					bind: res.value
				} : prev);
				else setError("取消扫码失败，请重试。");
			}
			function handleBindDialogKeyDown(event) {
				if (event.key === "Escape") {
					event.preventDefault();
					cancelBind();
					return;
				}
				if (event.key !== "Tab") return;
				const focusable = bindDialogRef.current?.querySelectorAll("button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex=\"-1\"])");
				if (!focusable?.length) {
					event.preventDefault();
					bindDialogRef.current?.focus();
					return;
				}
				const first = focusable[0];
				const last = focusable[focusable.length - 1];
				if (event.shiftKey && (document.activeElement === first || document.activeElement === bindDialogRef.current)) {
					event.preventDefault();
					last.focus();
				} else if (!event.shiftKey && document.activeElement === last) {
					event.preventDefault();
					first.focus();
				}
			}
			function handleRenameDialogKeyDown(event) {
				if (event.key === "Escape") {
					if (pending) return;
					event.preventDefault();
					closeRename();
					return;
				}
				if (event.key === "Enter" && event.target === nameInputRef.current) {
					if (pending || event.nativeEvent.isComposing) return;
					event.preventDefault();
					saveRename();
					return;
				}
				if (event.key !== "Tab") return;
				const focusable = event.currentTarget.querySelectorAll("button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex=\"-1\"])");
				if (!focusable.length) {
					event.preventDefault();
					nameInputRef.current?.focus();
					return;
				}
				const first = focusable[0];
				const last = focusable[focusable.length - 1];
				if (event.shiftKey && document.activeElement === first) {
					event.preventDefault();
					last.focus();
				} else if (!event.shiftKey && document.activeElement === last) {
					event.preventDefault();
					first.focus();
				}
			}
			async function saveAccount() {
				if (!selected || !draft || pending || pinnedMissingTarget || inboxMissingTarget) return;
				setPending(true);
				setError("");
				setNotice("");
				try {
					const res = await connection.rpc.call("/api", "dsh-weixin/account-configure", {
						accountId: selected.accountId,
						expectedRevision: selected.revision,
						label: draft.label,
						enabled: draft.enabled,
						routing: {
							...draft.routing,
							allowPinnedSession: draft.routing.mode === "pinned" && draft.routing.allowPinnedSession
						}
					});
					if (!res.ok || !res.value || typeof res.value !== "object") {
						setError(res.ok ? "配置未保存，请重试。" : res.error?.message || "配置未保存，可能有其他窗口修改了该用户。");
						return;
					}
					setOverview(res.value);
					setNotice("配置已保存");
				} catch {
					setError("无法保存用户配置，请稍后重试。");
				} finally {
					setPending(false);
				}
			}
			async function disconnectSelected() {
				if (!selected) return;
				setPending(true);
				setError("");
				setNotice("");
				try {
					const res = await connection.rpc.call("/api", "dsh-weixin/account-disconnect", { accountId: selected.accountId });
					if (!res.ok || !res.value || typeof res.value !== "object") {
						setError("解绑失败，请稍后重试。");
						return;
					}
					const next = res.value;
					setOverview(next);
					setSelectedId(next.accounts[0]?.accountId ?? "");
					setConfirmDisconnect(false);
					setNotice("已解除该微信账号绑定");
				} finally {
					setPending(false);
				}
			}
			const dirty = Boolean(selected && draft && JSON.stringify(draftFromAccount(selected)) !== JSON.stringify(draft));
			const hasUnsavedChanges = subTab === "settings" && dirty;
			const mayNavigate = () => {
				if (!hasUnsavedChanges) return true;
				return window.confirm("当前页面有未保存的修改。确定放弃修改并离开吗？\n\n选择“取消”可留在此页保存修改。");
			};
			const selectAccount = (accountId) => {
				if (accountId === selectedId || !mayNavigate()) return;
				const account = overview?.accounts.find((item) => item.accountId === accountId);
				if (!account) return;
				setSelectedId(accountId);
				setDraft(draftFromAccount(account));
				setRenameOpen(false);
				setSessionPickerOpen(false);
				setNotice("");
				setError("");
			};
			function closeRename() {
				if (pending) return;
				setRenameOpen(false);
			}
			async function saveRename() {
				if (!selected || !draft || pending) return;
				const label = renameValue.trim();
				if (!label) {
					setError("名称不能为空。");
					return;
				}
				if (label === selected.label.trim()) return;
				const preservedDraft = {
					...draft,
					label
				};
				setPending(true);
				setError("");
				setNotice("");
				try {
					const result = await connection.rpc.call("/api", "dsh-weixin/account-configure", {
						accountId: selected.accountId,
						expectedRevision: selected.revision,
						label
					});
					if (!result.ok || !result.value || typeof result.value !== "object") {
						setError(result.ok ? "名称未保存，请重试。" : result.error?.message || "名称未保存，可能有其他窗口修改了该用户。");
						return;
					}
					const nextOverview = result.value;
					const nextSelected = nextOverview.accounts.find((account) => account.accountId === selected.accountId);
					preservedDraftAfterRenameRef.current = nextSelected?.revision !== selected.revision ? {
						accountId: selected.accountId,
						draft: preservedDraft
					} : null;
					setDraft(preservedDraft);
					setOverview(nextOverview);
					setRenameOpen(false);
					setNotice("名称已保存");
				} catch {
					setError("无法保存名称，请稍后重试。");
				} finally {
					setPending(false);
				}
			}
			const selectTab = (tab) => {
				if (tab === subTab || !mayNavigate()) return;
				if (subTab === "settings" && selected) setDraft(draftFromAccount(selected));
				setSubTab(tab);
			};
			const pinnedMissingTarget = Boolean(draft?.routing.mode === "pinned" && !draft.routing.pinnedSessionId);
			const legacyPinnedTarget = Boolean(draft?.routing.mode === "pinned" && draft.routing.pinnedSessionId && !draft.routing.allowPinnedSession);
			const inboxTargets = overview?.inboxTargets ?? [];
			const inboxTargetId = draft?.routing.inboxTargetId;
			const inboxTargetAvailable = inboxTargets.some((target) => target.id === inboxTargetId);
			const inboxMissingTarget = draft?.routing.mode === "inbox" && !inboxTargetAvailable;
			const showSessionPicker = pinnedMissingTarget || sessionPickerOpen;
			const savedDisplay = parseSavedSessionDisplay(draft?.routing.pinnedSessionTitle);
			const selectedDisplayName = draft?.label.trim() || selected?.label || "";
			const currentSessionOption = sessions.find((item) => item.sessionId === draft?.routing.pinnedSessionId);
			const currentSessionDisplay = draft?.routing.pinnedSessionId ? currentSessionOption ? {
				workspace: currentSessionOption.workspace,
				title: currentSessionOption.title
			} : savedDisplay : void 0;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "wx-workbench",
				"aria-label": "微信用户管理",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
        .wx-workbench {
          flex: 1;
          min-height: 0;
          display: grid;
          grid-template-columns: 224px minmax(0, 1fr);
          grid-template-rows: auto minmax(0, 1fr);
          overflow: hidden;
        }
        .wx-app-head {
          grid-column: 1 / -1;
          padding: 17px 24px;
          border-bottom: 1px solid var(--wx-border);
          font-size: 20px;
          font-weight: 650;
        }

        /* ── Left User Sidebar ── */
        .wx-sidebar {
          display: flex;
          flex-direction: column;
          min-height: 0;
          background: var(--wx-bg);
          border-right: 0.5px solid var(--wx-border-subtle);
        }
        .wx-sidebar-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 18px 16px 14px;
        }
        .wx-brand-name {
          font-size: 14px;
          font-weight: 650;
          letter-spacing: -0.01em;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .wx-user-list {
          flex: 1;
          overflow-y: auto;
          list-style: none;
          margin: 0;
          padding: 0 8px 16px;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .wx-user-row {
          width: 100%;
          text-align: left;
          padding: 9px 10px;
          border: 0;
          border-radius: 9px;
          background: transparent;
          color: inherit;
          font: inherit;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 10px;
          transition: background 140ms ease;
        }
        .wx-user-row:hover { background: var(--wx-hover); }
        .wx-user-row:focus-visible { outline: 2px solid var(--wx-brand); outline-offset: -2px; }
        .wx-user-row[aria-current="true"] { background: var(--wx-active); }

        .wx-status-dot {
          width: 8px;
          height: 8px;
          border-radius: 999px;
          display: inline-block;
          flex: none;
        }
        .is-connected { background: var(--wx-green); }
        .is-connecting { background: var(--wx-amber); }
        .is-expired, .is-error { background: var(--wx-danger); }
        .is-disabled { background: var(--wx-ink-3); opacity: 0.6; }

        .wx-user-text { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
        .wx-user-name {
          font-size: 13.5px;
          font-weight: 550;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wx-user-row[aria-current="true"] .wx-user-name { font-weight: 650; }
        .wx-user-sub {
          font-size: 11.5px;
          color: var(--wx-ink-3);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        /* ── Right Main Canvas ── */
        .wx-canvas {
          position: relative;
          min-width: 0;
          height: 100%;
          overflow-y: auto;
          background: var(--wx-bg);
        }
        .wx-canvas-inner {
          max-width: 920px;
          margin: 0;
          padding: 26px clamp(20px, 3vw, 42px) 48px;
          display: flex;
          flex-direction: column;
          gap: 26px;
        }

        /* Feedback & QR Bind Sheet */
        .wx-toast {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 10px 14px;
          border-radius: 10px;
          font-size: 13px;
          margin: 0;
        }
        .wx-toast.is-error {
          background: color-mix(in srgb, var(--wx-danger) 10%, transparent);
          color: var(--wx-danger);
        }
        .wx-toast.is-notice {
          padding: 0;
          color: var(--wx-green);
        }
        .wx-bind-sheet {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 20px;
          padding: 18px 20px;
          border-radius: 14px;
          background: var(--wx-card);
          border: 0.5px solid var(--wx-border);
          box-shadow: 0 4px 20px rgba(15, 23, 42, 0.06);
        }
        .wx-qr-box {
          width: 152px;
          height: 152px;
          padding: 8px;
          border-radius: 10px;
          background: #ffffff;
          border: 0.5px solid var(--wx-border);
          display: flex;
          align-items: center;
          justify-content: center;
          flex: none;
        }
        .wx-qr-box img { width: 100%; height: 100%; object-fit: contain; display: block; border-radius: 4px; }
        .wx-modal-backdrop {
          position: fixed;
          inset: 0;
          z-index: 10000;
          display: grid;
          place-items: center;
          padding: 24px;
          background: rgba(15, 23, 42, 0.42);
          backdrop-filter: blur(2px);
        }
        .wx-bind-dialog {
          width: min(560px, 100%);
          max-height: min(90vh, 720px);
          overflow-y: auto;
          outline: none;
          background: var(--wx-card);
          color: var(--wx-ink);
          border: 1px solid var(--wx-border);
          border-radius: 16px;
          padding: 22px;
          box-shadow: 0 24px 72px rgba(15, 23, 42, 0.24);
        }
        .wx-bind-dialog .wx-qr-box { width: 168px; height: 168px; }

        /* User Header & Underline Tabs */
        .wx-head {
          display: flex;
          flex-direction: column;
          gap: 18px;
        }
        .wx-head-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          flex-wrap: wrap;
        }
        .wx-head-id { flex: 1; min-width: 0; }
        .wx-head-title {
          margin: 0;
          font-size: 20px;
          font-weight: 650;
          letter-spacing: -0.02em;
          line-height: 1.25;
          overflow-wrap: anywhere;
        }
        .wx-head-meta {
          display: flex;
          align-items: center;
          gap: 8px;
          margin-top: 3px;
          font-size: 12.5px;
          color: var(--wx-ink-3);
        }
        .wx-binding-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }

        .wx-tabs {
          display: flex;
          gap: 22px;
          border-bottom: 0.5px solid var(--wx-border);
        }
        .wx-tab {
          position: relative;
          padding: 0 2px 10px;
          border: 0;
          background: transparent;
          color: var(--wx-ink-3);
          font: inherit;
          font-size: 13.5px;
          font-weight: 500;
          cursor: pointer;
          transition: color 150ms ease;
        }
        .wx-tab:hover { color: var(--wx-ink); }
        .wx-tab[aria-selected="true"] { color: var(--wx-brand); font-weight: 600; }
        .wx-tab[aria-selected="true"]::after {
          content: '';
          position: absolute;
          left: 0;
          right: 0;
          bottom: -0.5px;
          height: 2px;
          border-radius: 2px;
          background: var(--wx-brand);
        }
        .wx-tab:focus-visible { outline: 2px solid var(--wx-brand); outline-offset: 4px; border-radius: 4px; }

        /* Settings Groups (Apple / Linear clean grouped rows — zero nested box soup) */
        .wx-group { display: flex; flex-direction: column; gap: 0; }
        .wx-group-label {
          margin: 0;
          padding: 0 0 6px;
          font-size: 12px;
          font-weight: 600;
          color: var(--wx-ink-3);
          letter-spacing: 0.02em;
        }
        .wx-card {
          border: 0;
          background: transparent;
          overflow: visible;
        }
        .wx-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 20px;
          padding: 13px 0;
          border-bottom: 1px solid var(--wx-border-subtle);
        }
        .wx-row:first-child { border-top: 0; }
        .wx-row-col {
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 10px 0;
          border-bottom: 1px solid var(--wx-border-subtle);
        }
        .wx-row-col:first-child { border-top: 0; }
        .wx-row-copy { flex: 1 1 240px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
        .wx-row-col > .wx-row-copy { flex: none; }
        .wx-row-title { font-size: 14px; font-weight: 600; color: var(--wx-ink); line-height: 1.4; }
        .wx-row-desc { max-width: 50ch; font-size: 13px; color: var(--wx-ink-3); line-height: 1.5; margin: 0; }

        .wx-input {
          min-height: 34px;
          padding: 6px 11px;
          border-radius: 8px;
          border: 0.5px solid var(--wx-border);
          background: var(--wx-bg);
          color: var(--wx-ink);
          font: inherit;
          font-size: 13px;
          transition: border-color 140ms ease, box-shadow 140ms ease;
        }
        .wx-select { min-width: 152px; max-width: 100%; padding-inline: 10px 25px; cursor: pointer; }
        .wx-input:focus {
          outline: none;
          border-color: var(--wx-brand);
          box-shadow: 0 0 0 3px color-mix(in srgb, var(--wx-brand) 15%, transparent);
        }

        /* Strategy selector */
        .wx-mode-grid { display: inline-flex; flex-wrap: wrap; max-width: 100%; align-items: center; gap: 2px; flex: none; padding: 2px; border: 1px solid var(--wx-border-subtle); border-radius: 8px; }
        .wx-mode-btn {
          text-align: left;
          flex: none;
          padding: 7px 10px;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: inherit;
          font: inherit;
          cursor: pointer;
          display: flex;
          flex-direction: row;
          gap: 0;
          transition: color 150ms ease;
        }
        .wx-mode-btn:hover { color: var(--wx-brand); }
        .wx-mode-btn:focus-visible { outline: 2px solid var(--wx-brand); outline-offset: 2px; }
        .wx-mode-btn[aria-pressed="true"] { color: var(--wx-brand); background: color-mix(in srgb, var(--wx-brand) 10%, transparent); }
        .wx-mode-title { font-size: 13.5px; font-weight: 600; }
        .wx-rename-trigger { flex: none; }
        .wx-rename-dialog { width: min(420px, 100%); }
        .wx-rename-dialog h3 { margin: 0 0 6px; font-size: 17px; }
        .wx-rename-dialog p { margin: 0 0 16px; color: var(--wx-ink-3); font-size: 13px; }
        .wx-rename-dialog input { width: 100%; }
        .wx-rename-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
        .wx-switch {
          display: inline-flex;
          align-items: center;
          width: 38px;
          height: 22px;
          flex: none;
          padding: 2px;
          border: 0;
          border-radius: 999px;
          background: var(--wx-border);
          cursor: pointer;
        }
        .wx-switch span {
          width: 18px;
          height: 18px;
          border-radius: 50%;
          background: var(--wx-card);
        }
        .wx-switch[aria-checked="true"] { background: var(--wx-brand); justify-content: flex-end; }
        .wx-switch:focus-visible { outline: 2px solid var(--wx-brand); outline-offset: 3px; }
        .wx-switch:disabled { opacity: 0.6; cursor: default; }

        /* Session Picker (Workspace + Session Title, zero UUIDs) */
        .wx-session-block { display: flex; flex-direction: column; gap: 8px; }
        .wx-session-block > .wx-row { padding: 0; border-bottom: 0; }
        .wx-session-current { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
        .wx-session-current-copy { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
        .wx-session-current-workspace { color: var(--wx-ink-3); font-size: 12px; }
        .wx-session-current-title { overflow-wrap: anywhere; font-size: 15px; font-weight: 600; }
        .wx-search-bar { display: flex; gap: 8px; align-items: center; }
        .wx-search-field { position: relative; flex: 1; display: flex; align-items: center; }
        .wx-search-field svg { position: absolute; left: 10px; color: var(--wx-ink-3); pointer-events: none; }
        .wx-search-field input { width: 100%; padding-left: 31px; }
        .wx-session-list {
          max-height: 224px;
          overflow-y: auto;
          border-radius: 9px;
          border: 0;
          border-top: 1px solid var(--wx-border-subtle);
          border-bottom: 1px solid var(--wx-border-subtle);
          background: transparent;
          padding: 2px 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .wx-session-item {
          width: 100%;
          text-align: left;
          padding: 8px 10px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: inherit;
          font: inherit;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          transition: background 120ms ease;
        }
        .wx-session-item:hover { background: var(--wx-hover); }
        .wx-session-item[aria-selected="true"] { background: var(--wx-active); }
        .wx-session-main { min-width: 0; display: flex; align-items: center; gap: 8px; flex: 1; }
        .wx-ws-pill {
          flex: none;
          max-width: 136px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          padding: 2px 7px;
          border-radius: 5px;
          font-size: 11.5px;
          font-weight: 550;
          background: var(--wx-layer-2);
          color: var(--wx-ink-2);
        }
        .wx-session-item[aria-selected="true"] .wx-ws-pill {
          background: color-mix(in srgb, var(--wx-brand) 15%, var(--wx-card));
          color: var(--wx-brand);
        }
        .wx-session-name {
          font-size: 13px;
          font-weight: 500;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .wx-session-meta { display: inline-flex; align-items: center; gap: 6px; flex: none; font-size: 11.5px; color: var(--wx-green); }
        .wx-session-empty { padding: 18px; text-align: center; font-size: 12.5px; color: var(--wx-ink-3); }

        /* Floating Save Bar (only when dirty) */
        .wx-save-dock {
          position: sticky;
          bottom: -1px;
          margin-top: 0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          padding: 11px 0;
          flex-wrap: wrap;
          background: var(--wx-bg);
          border-top: 1px solid var(--wx-border-subtle);
        }
        .wx-settings-save { border-top: 0; }
        .wx-save-msg { font-size: 13px; color: var(--wx-ink-2); }
        .wx-save-msg.is-warn { color: var(--wx-amber); }

        .wx-empty {
          height: 100%;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          padding: 40px 24px;
          gap: 10px;
        }

        @media (max-width: 680px) {
          .wx-workbench { grid-template-columns: 1fr; grid-template-rows: auto auto minmax(0, 1fr); overflow-y: auto; }
          .wx-sidebar { border-right: 0; border-bottom: 0.5px solid var(--wx-border-subtle); }
          .wx-canvas { overflow-y: visible; height: auto; }
          .wx-canvas-inner { padding: 20px 18px 64px; }
          .wx-row { flex-wrap: wrap; gap: 10px; }
          .wx-row-copy { flex-basis: 140px; }
          .wx-binding-actions, .wx-session-current { max-width: 100%; margin-inline-start: auto; }
        }
      ` }),
					renameOpen && selected && draft && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "wx-modal-backdrop",
						onMouseDown: (event) => {
							if (event.target === event.currentTarget) closeRename();
						},
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "wx-bind-dialog wx-rename-dialog",
							role: "dialog",
							"aria-modal": "true",
							"aria-labelledby": "wx-rename-title",
							onKeyDown: handleRenameDialogKeyDown,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
									id: "wx-rename-title",
									children: "修改账号名称"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: "新名称会显示在微信用户列表中。" }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									ref: nameInputRef,
									className: "wx-input",
									type: "text",
									maxLength: 64,
									value: renameValue,
									"aria-label": "微信账号名称",
									onChange: (event) => {
										setRenameValue(event.currentTarget.value);
										setError("");
									}
								}),
								error && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "wx-toast is-error",
									role: "alert",
									children: error
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "wx-rename-actions",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dsh-weixin-button",
										disabled: pending,
										onClick: closeRename,
										children: "取消"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dsh-weixin-button dsh-weixin-button-primary",
										disabled: pending || !renameValue.trim() || renameValue.trim() === selected.label.trim(),
										onClick: () => {
											saveRename();
										},
										children: pending ? "正在保存…" : "保存名称"
									})]
								})
							]
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "wx-app-head",
						children: t("title")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("aside", {
						className: "wx-sidebar",
						"aria-label": "已绑定微信用户",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "wx-sidebar-head",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "wx-brand-name",
									children: "微信用户"
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
									ref: addButtonRef,
									type: "button",
									className: "dsh-weixin-button dsh-weixin-button-sm",
									disabled: bindState !== "idle" && bindState !== "error",
									onClick: () => {
										startBind();
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
										width: "12",
										height: "12",
										viewBox: "0 0 16 16",
										fill: "none",
										"aria-hidden": "true",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
											d: "M8 3v10M3 8h10",
											stroke: "currentColor",
											strokeWidth: "2",
											strokeLinecap: "round"
										})
									}), "扫码添加"]
								})]
							}),
							!overview && pending && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "wx-row-desc",
								style: { padding: "12px 16px" },
								children: "正在加载…"
							}),
							overview && overview.accounts.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "wx-row-desc",
								style: { padding: "12px 16px" },
								children: "暂无已绑定微信账号。点击「扫码添加」接入。"
							}),
							overview && overview.accounts.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
								className: "wx-user-list",
								children: overview.accounts.map((account) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
									type: "button",
									className: "wx-user-row",
									"aria-current": account.accountId === selectedId ? "true" : void 0,
									onClick: () => selectAccount(account.accountId),
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: `wx-status-dot is-${account.state}`,
										"aria-hidden": "true"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: "wx-user-text",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "wx-user-name",
											children: account.label
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "wx-user-sub",
											children: stateLabel(account.state)
										})]
									})]
								}) }, account.accountId))
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "wx-canvas",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "wx-canvas-inner",
							children: [
								error && !bindOpen && !renameOpen && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "wx-toast is-error",
									role: "alert",
									children: error
								}),
								bindOpen && overview && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "wx-modal-backdrop",
									onMouseDown: (event) => {
										if (event.target === event.currentTarget) cancelBind();
									},
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										ref: bindDialogRef,
										className: "wx-bind-dialog",
										role: "dialog",
										"aria-modal": "true",
										"aria-labelledby": "wx-bind-title",
										tabIndex: -1,
										onKeyDown: handleBindDialogKeyDown,
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "wx-bind-sheet",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "wx-qr-box",
												children: overview.bind.qr ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("img", {
													src: overview.bind.qr,
													alt: "微信登录二维码"
												}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "wx-row-desc",
													children: "生成中…"
												})
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												style: {
													flex: "1 1 240px",
													display: "flex",
													flexDirection: "column",
													gap: 10
												},
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", {
														id: "wx-bind-title",
														style: { fontSize: 15 },
														children: overview.bind.accountId ? "重新扫码刷新凭据" : "扫码添加微信用户"
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
														className: "wx-row-desc",
														children: [
															overview.bind.state === "starting" && "正在向微信服务端申请登录二维码…",
															overview.bind.state === "waiting" && "使用手机微信扫描二维码。",
															overview.bind.state === "scanned" && "已扫码，请在手机微信上点击确认登录。",
															overview.bind.state === "need-verification" && "请输入手机微信显示的 6 位数字验证码。",
															overview.bind.state === "error" && (overview.bind.error || "二维码已失效，请重新生成。")
														]
													}),
													error && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
														className: "wx-toast is-error",
														role: "alert",
														children: error
													}),
													overview.bind.state === "need-verification" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														style: {
															display: "flex",
															gap: 8
														},
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
															className: "wx-input",
															type: "text",
															inputMode: "numeric",
															placeholder: "6 位验证码",
															value: verifyCode,
															onChange: (e) => setVerifyCode(e.currentTarget.value.replace(/[^0-9]/gu, "").slice(0, 6)),
															"aria-label": "6 位验证码"
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
															type: "button",
															className: "dsh-weixin-button dsh-weixin-button-primary",
															disabled: verifyCode.length !== 6,
															onClick: () => {
																submitVerify();
															},
															children: "确定"
														})]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														style: {
															display: "flex",
															gap: 8
														},
														children: [overview.bind.state === "error" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
															type: "button",
															className: "dsh-weixin-button dsh-weixin-button-primary dsh-weixin-button-sm",
															onClick: () => {
																startBind(overview.bind.accountId);
															},
															children: "重新生成"
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
															type: "button",
															className: "dsh-weixin-button dsh-weixin-button-sm",
															onClick: () => {
																cancelBind();
															},
															children: "取消"
														})]
													})
												]
											})]
										})
									})
								}),
								!selected || !draft ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "wx-empty",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", {
											style: { fontSize: 16 },
											children: "选择或添加一位微信用户"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
											className: "wx-row-desc",
											style: { maxWidth: 360 },
											children: "在左侧选择已绑定的微信账号，即可配置独立会话路由、插件推送授权和查看消息记录。"
										}),
										overview?.accounts.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dsh-weixin-button dsh-weixin-button-primary",
											style: { marginTop: 6 },
											disabled: bindState !== "idle" && bindState !== "error",
											onClick: () => {
												startBind();
											},
											children: "扫码添加微信用户"
										})
									]
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
										className: "wx-head",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "wx-head-top",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: "wx-head-id",
												children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													style: { minWidth: 0 },
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
														className: "wx-head-title",
														children: selectedDisplayName
													}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "wx-head-meta",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: `wx-status-dot is-${selected.state}`,
															"aria-hidden": "true"
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: stateLabel(selected.state) })]
													})]
												})
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												ref: nameTriggerRef,
												type: "button",
												className: "dsh-weixin-button dsh-weixin-button-sm wx-rename-trigger",
												"aria-label": `修改名称：${selectedDisplayName}`,
												onClick: () => {
													setRenameValue(draft.label);
													setError("");
													setRenameOpen(true);
												},
												children: "修改名称"
											})]
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("nav", {
											className: "wx-tabs",
											role: "tablist",
											"aria-label": "用户工作区标签",
											children: [["settings", "会话设置"], ["history", "消息记录"]].map(([key, label]) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												role: "tab",
												className: "wx-tab",
												"aria-selected": subTab === key,
												onClick: () => selectTab(key),
												children: label
											}, key))
										})]
									}),
									notice && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: "wx-toast is-notice",
										role: "status",
										children: notice
									}),
									selected.error && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: "wx-toast is-error",
										role: "alert",
										children: selected.error
									}),
									subTab === "history" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MessageHistoryPanel, {
										connection,
										t,
										accountId: selected.accountId
									}, `${selected.accountId}:history`),
									subTab === "settings" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
											className: "wx-group",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
													className: "wx-group-label",
													children: "账号与消息"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													className: "wx-row",
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "wx-row-copy",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: "wx-row-title",
															children: "微信绑定"
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
															className: "wx-row-desc",
															children: confirmDisconnect ? "解除绑定后，此账号将停止收发微信消息。" : "更新登录凭据或解除此账号的绑定。"
														})]
													}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "wx-binding-actions",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
															type: "button",
															className: "dsh-weixin-button dsh-weixin-button-ghost dsh-weixin-button-sm",
															onClick: () => {
																startBind(selected.accountId);
															},
															children: "重新扫码"
														}), !confirmDisconnect ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
															type: "button",
															className: "dsh-weixin-button dsh-weixin-button-danger dsh-weixin-button-sm",
															onClick: () => setConfirmDisconnect(true),
															children: "解除绑定"
														}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
															type: "button",
															className: "dsh-weixin-button dsh-weixin-button-primary dsh-weixin-button-sm",
															disabled: pending,
															onClick: () => {
																disconnectSelected();
															},
															children: "确认解绑"
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
															type: "button",
															className: "dsh-weixin-button dsh-weixin-button-ghost dsh-weixin-button-sm",
															onClick: () => setConfirmDisconnect(false),
															children: "取消"
														})] })]
													})]
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													className: "wx-row",
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "wx-row-copy",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
															className: "wx-row-title",
															children: "微信消息收发"
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
															className: "wx-row-desc",
															children: "关闭后暂停此账号的消息收发。"
														})]
													}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														role: "switch",
														className: "wx-switch",
														"aria-label": "微信消息收发",
														"aria-checked": draft.enabled,
														disabled: pending,
														onClick: () => {
															setDraft({
																...draft,
																enabled: !draft.enabled
															});
														},
														children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { "aria-hidden": "true" })
													})]
												})
											]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
											className: "wx-group",
											id: "wx-session-routing",
											tabIndex: -1,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
												className: "wx-group-label",
												children: "会话路由"
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "wx-card",
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "wx-row",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
															className: "wx-row-copy",
															children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																className: "wx-row-title",
																children: "会话模式"
															}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
																className: "wx-row-desc",
																id: "wx-session-mode-description",
																children: draft.routing.mode === "auto" ? "每个微信私聊使用独立的 DSH 会话，通知发回该会话绑定的微信用户。" : draft.routing.mode === "pinned" ? "微信消息进入选中的 DSH 会话，沿用它的上下文和工具，该会话可向绑定用户发送通知。" : "微信消息直接交给选中的插件收件箱，该收件箱也可以向此微信用户发送通知。"
															})]
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
															className: "wx-mode-grid",
															role: "group",
															"aria-label": "目标会话策略",
															"aria-describedby": "wx-session-mode-description",
															children: [
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																	type: "button",
																	className: "wx-mode-btn",
																	"aria-pressed": draft.routing.mode === "auto",
																	disabled: pending,
																	onClick: () => {
																		setSessionPickerOpen(false);
																		setDraft({
																			...draft,
																			routing: {
																				...draft.routing,
																				mode: "auto"
																			}
																		});
																	},
																	children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																		className: "wx-mode-title",
																		children: "独立会话"
																	})
																}),
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																	type: "button",
																	className: "wx-mode-btn",
																	"aria-pressed": draft.routing.mode === "pinned",
																	disabled: pending,
																	onClick: () => {
																		if (draft.routing.mode === "pinned") return;
																		setSessionPickerOpen(false);
																		setSessionQuery("");
																		setDraft({
																			...draft,
																			routing: {
																				...draft.routing,
																				mode: "pinned",
																				allowPinnedSession: true
																			}
																		});
																	},
																	children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																		className: "wx-mode-title",
																		children: "指定会话"
																	})
																}),
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																	type: "button",
																	className: "wx-mode-btn",
																	"aria-pressed": draft.routing.mode === "inbox",
																	disabled: pending,
																	onClick: () => {
																		setSessionPickerOpen(false);
																		setDraft({
																			...draft,
																			routing: {
																				...draft.routing,
																				mode: "inbox"
																			}
																		});
																	},
																	children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																		className: "wx-mode-title",
																		children: "收件箱"
																	})
																})
															]
														})]
													}),
													draft.routing.mode === "inbox" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "wx-row",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
															className: "wx-row-copy",
															children: [
																/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
																	className: "wx-row-title",
																	htmlFor: "wx-inbox-target",
																	children: "接收插件"
																}),
																inboxTargets.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
																	className: "wx-row-desc",
																	children: "当前没有已注册收件箱的插件。"
																}),
																inboxTargetId && !inboxTargetAvailable && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
																	className: "wx-row-desc",
																	children: "原接收插件已不可用，请重新选择。"
																})
															]
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
															id: "wx-inbox-target",
															className: "wx-input wx-select",
															value: inboxTargetAvailable ? inboxTargetId : "",
															disabled: pending || inboxTargets.length === 0,
															onChange: (event) => setDraft({
																...draft,
																routing: {
																	...draft.routing,
																	inboxTargetId: event.currentTarget.value
																}
															}),
															children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																value: "",
																disabled: true,
																children: "选择插件收件箱"
															}), inboxTargets.map((target) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("option", {
																value: target.id,
																children: [
																	target.plugin,
																	" · ",
																	target.title
																]
															}, target.id))]
														})]
													}),
													draft.routing.mode === "pinned" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "wx-row-col wx-session-block",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
															className: "wx-row",
															children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
																className: "wx-row-copy",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																	className: "wx-row-title",
																	children: "目标会话"
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
																	className: "wx-row-desc",
																	children: legacyPinnedTarget ? "此会话尚未启用。重新选择并保存后开始投递。" : "接收该账号消息的 DSH 会话。"
																})]
															}), currentSessionDisplay && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
																className: "wx-session-current",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
																	className: "wx-session-current-copy",
																	children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																		className: "wx-session-current-workspace",
																		children: currentSessionDisplay.workspace
																	}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", {
																		className: "wx-session-current-title",
																		children: currentSessionDisplay.title
																	})]
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																	type: "button",
																	className: "dsh-weixin-button dsh-weixin-button-sm",
																	"aria-expanded": showSessionPicker,
																	"aria-controls": showSessionPicker ? "wx-session-list" : void 0,
																	disabled: pending,
																	onClick: () => setSessionPickerOpen((open) => !open),
																	children: showSessionPicker ? "收起" : "更改"
																})]
															})]
														}), showSessionPicker && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
															className: "wx-search-bar",
															children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
																className: "wx-search-field",
																children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
																	width: "14",
																	height: "14",
																	viewBox: "0 0 16 16",
																	fill: "none",
																	"aria-hidden": "true",
																	children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
																		cx: "7.2",
																		cy: "7.2",
																		r: "4.8",
																		stroke: "currentColor",
																		strokeWidth: "1.6"
																	}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
																		d: "M11 11l3 3",
																		stroke: "currentColor",
																		strokeWidth: "1.6",
																		strokeLinecap: "round"
																	})]
																}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
																	className: "wx-input",
																	type: "search",
																	"aria-label": "搜索工作区或会话",
																	placeholder: "搜索工作区或会话",
																	value: sessionQuery,
																	disabled: pending,
																	onChange: (e) => setSessionQuery(e.currentTarget.value)
																})]
															}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																type: "button",
																className: "dsh-weixin-button dsh-weixin-button-sm",
																disabled: pending || sessionsLoading,
																onClick: () => {
																	loadSessions(sessionQuery);
																},
																children: sessionsLoading ? "刷新中…" : "刷新"
															})]
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
															id: "wx-session-list",
															className: "wx-session-list",
															role: "listbox",
															"aria-label": "已有 DSH 会话",
															children: [sessions.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
																className: "wx-session-empty",
																children: sessionsLoading ? "正在读取会话…" : "没有找到匹配的 DSH 会话"
															}), sessions.map((item) => {
																const isPicked = draft.routing.pinnedSessionId === item.sessionId;
																return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
																	type: "button",
																	role: "option",
																	"aria-selected": isPicked,
																	className: "wx-session-item",
																	disabled: pending,
																	onClick: () => {
																		setDraft({
																			...draft,
																			routing: {
																				...draft.routing,
																				allowPinnedSession: true,
																				pinnedSessionId: item.sessionId,
																				pinnedSessionTitle: `${item.workspace} · ${item.title}`
																			}
																		});
																		setSessionPickerOpen(false);
																	},
																	children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
																		className: "wx-session-main",
																		children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																			className: "wx-ws-pill",
																			title: item.cwd || item.workspace,
																			children: item.workspace
																		}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
																			className: "wx-session-name",
																			title: item.title,
																			children: item.title
																		})]
																	}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
																		className: "wx-session-meta",
																		children: [item.active && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: "活跃" }), isPicked && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
																			width: "14",
																			height: "14",
																			viewBox: "0 0 16 16",
																			fill: "none",
																			"aria-hidden": "true",
																			children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
																				d: "M3.5 8.5L6.5 11.5L12.5 4.5",
																				stroke: "var(--wx-brand)",
																				strokeWidth: "2",
																				strokeLinecap: "round",
																				strokeLinejoin: "round"
																			})
																		})]
																	})]
																}, item.sessionId);
															})]
														})] })]
													}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: "wx-row",
														children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
															className: "wx-row-title",
															htmlFor: "wx-session-unavailable",
															children: "目标会话不可用时"
														}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
															id: "wx-session-unavailable",
															className: "wx-input wx-select",
															value: draft.routing.onPinnedUnavailable,
															disabled: pending,
															onChange: (event) => setDraft({
																...draft,
																routing: {
																	...draft.routing,
																	onPinnedUnavailable: event.currentTarget.value === "reject" ? "reject" : "fallback_auto"
																}
															}),
															children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																value: "reject",
																children: "拒绝并提示"
															}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
																value: "fallback_auto",
																children: "改用独立会话"
															})]
														})]
													})] })
												]
											})]
										}),
										dirty && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "wx-save-dock wx-settings-save",
											role: "region",
											"aria-label": "保存配置",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: `wx-save-msg${pinnedMissingTarget || inboxMissingTarget ? " is-warn" : ""}`,
												children: pinnedMissingTarget ? "请先选择一个目标 DSH 会话" : inboxMissingTarget ? "请先选择插件收件箱" : "配置已修改，尚未保存"
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												style: {
													display: "flex",
													gap: 8
												},
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dsh-weixin-button dsh-weixin-button-ghost dsh-weixin-button-sm",
													disabled: pending,
													onClick: () => {
														setSessionPickerOpen(false);
														setSessionQuery("");
														setDraft(draftFromAccount(selected));
													},
													children: "放弃"
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "dsh-weixin-button dsh-weixin-button-primary dsh-weixin-button-sm",
													disabled: pending || pinnedMissingTarget || inboxMissingTarget,
													onClick: () => {
														saveAccount();
													},
													children: pending ? "正在保存…" : "保存配置"
												})]
											})]
										})
									] })
								] })
							]
						})
					})
				]
			});
		}
		// src/client.tsx
		const NS = "weixin";
		const PANEL_ID = "weixin";
		const en = {
			title: "Weixin ClawBot",
			usersTab: "Users",
			pluginsTab: "Plugin access",
			historyTab: "Message history",
			historyTitle: "Message history",
			historyAll: "All",
			historyInbound: "Weixin to DSH",
			historyOutbound: "DSH to Weixin",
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
			historyInboundLabel: "Weixin to DSH",
			historyOutboundLabel: "DSH to Weixin",
			historyView: "History view",
			historyTimeline: "By time",
			historyByBusiness: "By business",
			historyChooseBusiness: "Choose a business",
			historySearchBusiness: "Search businesses",
			historySearchHistory: "Search this business’s history",
			historyNoBusinesses: "No businesses available.",
			historyNoGroups: "No message history found for this business.",
			historyGroupMessages: "Messages in this conversation",
			historyNoBusinessMatches: "No matching businesses.",
			historyNoMatches: "No matching messages.",
			historyMoreGroups: "Load more conversations",
			historyPush: "Proactive messages",
			historyUnthreaded: "Unthreaded",
			historyUnknownBusiness: "Unknown business",
			historyShowMatches: "Show matches",
			historyShowFullConversation: "Show full conversation",
			historyShowAllMessages: "Show all messages"
		};
		const zh = {
			title: "微信 ClawBot",
			usersTab: "用户",
			pluginsTab: "插件授权",
			historyTab: "消息记录",
			historyTitle: "消息记录",
			historyAll: "全部",
			historyInbound: "微信发往 DSH",
			historyOutbound: "DSH 发往微信",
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
			historyDirection: "消息方向",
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
			historyInboundLabel: "微信发往 DSH",
			historyOutboundLabel: "DSH 发往微信",
			historyView: "消息记录视图",
			historyTimeline: "按时间",
			historyByBusiness: "按业务",
			historyChooseBusiness: "选择业务",
			historySearchBusiness: "搜索业务",
			historySearchHistory: "搜索此业务的消息记录",
			historyNoBusinesses: "暂无可查看的业务。",
			historyNoGroups: "此业务暂无消息记录。",
			historyGroupMessages: "此会话中的消息",
			historyNoBusinessMatches: "没有匹配的业务。",
			historyNoMatches: "没有找到匹配的消息。",
			historyMoreGroups: "加载更多会话",
			historyPush: "主动推送",
			historyUnthreaded: "未关联会话",
			historyUnknownBusiness: "归属未知",
			historyShowMatches: "查看匹配消息",
			historyShowFullConversation: "查看完整会话",
			historyShowAllMessages: "查看全部消息"
		};
		const inject = [
			"slots",
			"connection",
			"locale"
		];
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
		function WeixinPanel({ t, connection }) {
			const titleId = (0, react.useId)();
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("main", {
				className: "dsh-weixin-page",
				"aria-labelledby": titleId,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
        .dsh-weixin-page {
          /* Native DSH design-platform tokens with safe fallbacks */
          --wx-bg: var(--dsw-alias-bg-base, #ffffff);
          --wx-layer-1: var(--dsw-alias-bg-layer-1, #f8fafc);
          --wx-layer-2: var(--dsw-alias-bg-layer-2, #f1f5f9);
          --wx-card: var(--dsw-alias-card-fill, #ffffff);
          --wx-hover: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.04));
          --wx-active: var(--dsw-alias-interactive-bg-active, rgba(37, 99, 235, 0.08));
          --wx-border: var(--dsw-alias-border-l2, #e2e8f0);
          --wx-border-subtle: var(--dsw-alias-border-l3, rgba(15, 23, 42, 0.08));
          --wx-ink: var(--dsw-alias-label-primary, #0f172a);
          --wx-ink-2: var(--dsw-alias-label-secondary, #475569);
          --wx-ink-3: var(--dsw-alias-label-tertiary, #64748b);
          --wx-brand: var(--dsw-alias-brand-primary, #2563eb);
          --wx-btn-primary: var(--dsw-alias-button-primary-fill, #2563eb);
          --wx-btn-primary-hover: var(--dsw-alias-button-primary-hover, #1d4ed8);
          --wx-on-primary: var(--dsw-alias-label-on-color, #ffffff);
          --wx-green: #059669;
          --wx-amber: var(--dsw-alias-state-warn-primary, #d97706);
          --wx-danger: var(--dsw-alias-state-error-primary, #dc2626);

          height: 100%;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          color: var(--wx-ink);
          background: var(--wx-bg);
          font-family: inherit;
          -webkit-font-smoothing: antialiased;
        }
        .dsh-weixin-page * { box-sizing: border-box; }
        .dsh-weixin-sr-only {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip: rect(0, 0, 0, 0);
          white-space: nowrap;
        }
        .dsh-weixin-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          min-height: 32px;
          padding: 0 12px;
          border-radius: 8px;
          border: 0.5px solid var(--wx-border);
          background: var(--wx-card);
          color: var(--wx-ink);
          font: inherit;
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
          transition: background 150ms ease, border-color 150ms ease, color 150ms ease, opacity 150ms ease;
        }
        .dsh-weixin-button:hover:not(:disabled) {
          background: var(--wx-hover);
          border-color: var(--wx-border);
        }
        .dsh-weixin-button:focus-visible {
          outline: 2px solid var(--wx-brand);
          outline-offset: 2px;
        }
        .dsh-weixin-button:disabled { opacity: 0.45; cursor: not-allowed; }
        .dsh-weixin-button-primary {
          background: var(--wx-btn-primary);
          border-color: transparent;
          color: var(--wx-on-primary);
        }
        .dsh-weixin-button-primary:hover:not(:disabled) {
          background: var(--wx-btn-primary-hover);
          color: var(--wx-on-primary);
        }
        .dsh-weixin-button-ghost {
          background: transparent;
          border-color: transparent;
          color: var(--wx-ink-2);
        }
        .dsh-weixin-button-ghost:hover:not(:disabled) {
          background: var(--wx-hover);
          color: var(--wx-ink);
        }
        .dsh-weixin-button-danger {
          background: transparent;
          border-color: transparent;
          color: var(--wx-danger);
        }
        .dsh-weixin-button-danger:hover:not(:disabled) {
          background: color-mix(in srgb, var(--wx-danger) 10%, transparent);
          color: var(--wx-danger);
        }
        .dsh-weixin-button-sm { min-height: 28px; padding: 0 10px; font-size: 12.5px; border-radius: 7px; }
        @media (prefers-reduced-motion: reduce) {
          .dsh-weixin-page *, .dsh-weixin-page *::before, .dsh-weixin-page *::after {
            transition-duration: 0.01ms !important;
          }
        }
      ` }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h1", {
						id: titleId,
						className: "dsh-weixin-sr-only",
						children: t("title")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(UsersPanel, {
						connection,
						t
					})
				]
			});
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map