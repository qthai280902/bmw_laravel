import './bootstrap';

import { Livewire, Alpine } from '../../vendor/livewire/livewire/dist/livewire.esm';
import collapse from '@alpinejs/collapse';

Alpine.plugin(collapse);
window.Alpine = Alpine;
window.Livewire = Livewire;

window.syncComparisonButtons = function () {
    if (typeof window.getComparisonIds !== 'function') {
        return;
    }

    window.dispatchEvent(new CustomEvent('comparison-updated', {
        detail: window.getComparisonIds(),
    }));
};

window.initScrollReveal = function (root = document) {
    if (!('IntersectionObserver' in window)) {
        root.querySelectorAll('.reveal-on-scroll').forEach((el) => el.classList.add('is-revealed'));
        return;
    }

    const observer = new IntersectionObserver((entries, obs) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) {
                entry.target.classList.add('is-revealed');
                obs.unobserve(entry.target);
            }
        });
    }, { threshold: 0.08, rootMargin: '0px 0px -30px 0px' });

    root.querySelectorAll('.reveal-on-scroll:not(.is-revealed)').forEach((el) => observer.observe(el));
};

document.addEventListener('DOMContentLoaded', () => {
    window.initScrollReveal();
});

document.addEventListener('livewire:navigated', () => {
    window.initScrollReveal();
    window.syncComparisonButtons();
});

Livewire.hook('morph.updated', () => {
    window.requestAnimationFrame(() => {
        window.initScrollReveal();
        window.syncComparisonButtons();
    });
});

window.aiAssistantWidget = (configOrEl) => {
    let resolvedConfig = configOrEl || {};
    if (typeof HTMLElement !== 'undefined' && configOrEl instanceof HTMLElement) {
        try {
            const rawScript = configOrEl.querySelector('[data-ai-widget-config]')?.textContent || '{}';
            resolvedConfig = JSON.parse(rawScript);
        } catch (error) {
            resolvedConfig = {};
        }
    }
    const config = resolvedConfig;

    return {
    config,
    panelOpen: false,
    isExpanded: false,
    isComposing: false,
    sideTabVisible: false,
    messages: [],
    input: '',
    loading: false,
    streaming: false,
    _initialized: false,
    inFlightHistory: null,
    inFlightStream: false,
    abortController: null,
    selectedImage: null,
    selectedImagePreview: null,
    selectedImageName: null,
    imageError: null,
    pageContextOverride: null,
    activePageContext: {
        product_slug: null,
        product_name: null,
    },
    revealTimer: null,
    stateKey: 'bmw_ai_assistant_state_v4',
    launcherPosKey: 'bmw_ai_launcher_pos_v1',
    launcherX: null,
    launcherY: null,
    isDraggingLauncher: false,
    dragMoved: false,
    suppressLauncherClick: false,
    visitorKey: 'bmw_ai_visitor_id',
    syncChannelName: 'bmw_ai_assistant_sync',
    syncChannel: null,
    visitorId: null,
    legacyStateKeys: [
        'bmw_ai_assistant_state_v2',
        'bmw_ai_assistant_state_v3',
        'bmw_ai_assistant_position',
    ],
    maxStoredMessages: 16,

    get hasMessages() {
        return this.messages.length > 0;
    },

    get launcherHasCustomPos() {
        return Number.isFinite(this.launcherX) && Number.isFinite(this.launcherY);
    },

    get isLauncherOnLeftHalf() {
        if (!this.launcherHasCustomPos) {
            return false;
        }
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        const btnW = this.$refs.launcherBtn?.offsetWidth || (vw >= 640 ? 190 : 70);
        return (this.launcherX + (btnW / 2)) < (vw / 2);
    },

    get launcherPositionStyle() {
        if (!this.launcherHasCustomPos) {
            return '';
        }
        return `left: ${Math.round(this.launcherX)}px; top: ${Math.round(this.launcherY)}px; right: auto; bottom: auto;`;
    },

    init() {
        if (this._initialized) {
            return;
        }
        this._initialized = true;

        this.clearLegacyState();
        this.visitorId = this.ensureVisitorId();
        this.activePageContext = this.detectPageContext();
        this.attachVisitorIdToForms();
        this.restoreLauncherPosition();
        this.restoreState();
        this.setupCrossTabSync();
        if (!this.messages.some((item) => item?.role === 'user')) {
            this.rehydrateFromServer();
        }
        this.scrollMessages();

        window.addEventListener('resize', () => {
            this.clampLauncherToViewport();
            if (this.panelOpen) {
                this.scrollMessages();
            }
        });

        window.addEventListener('bmw-ai:ask', (event) => {
            this.handleContextualAsk(event?.detail || {});
        });

        document.addEventListener('submit', () => this.attachVisitorIdToForms(), true);
    },

    setupCrossTabSync() {
        window.addEventListener('storage', (event) => {
            if (event.key === this.stateKey || event.key === this.visitorKey) {
                this.syncFromLocalStorage();
            }
        });

        if (typeof BroadcastChannel !== 'undefined') {
            try {
                this.syncChannel = new BroadcastChannel(this.syncChannelName);
                this.syncChannel.onmessage = (event) => {
                    if (event?.data?.type === 'sync') {
                        this.syncFromLocalStorage();
                    }
                };
            } catch (error) {
                this.syncChannel = null;
            }
        }
    },

    broadcastSync() {
        if (!this.syncChannel) {
            return;
        }

        try {
            this.syncChannel.postMessage({
                type: 'sync',
                visitorId: this.visitorId,
                updatedAt: Date.now(),
            });
        } catch (error) {
            void error;
        }
    },

    syncVisitorId(nextVisitorId) {
        if (!this.isValidVisitorId(nextVisitorId)) {
            return;
        }

        this.visitorId = nextVisitorId;
        try {
            localStorage.setItem(this.visitorKey, nextVisitorId);
        } catch (error) {
            void error;
        }
        this.attachVisitorIdToForms();
    },

    syncFromLocalStorage() {
        this.stopProgressiveReveal();

        try {
            const storedVisitor = localStorage.getItem(this.visitorKey);
            if (this.isValidVisitorId(storedVisitor)) {
                this.visitorId = storedVisitor;
                this.attachVisitorIdToForms();
            }
        } catch (error) {
            void error;
        }

        this.restoreState();
        this.scrollMessages();
    },

    async rehydrateFromServer() {
        const historyEndpoint = this.config.historyEndpoint || '/ai/showroom-assistant/history';
        if (!historyEndpoint || typeof fetch !== 'function') {
            return;
        }

        if (this.inFlightHistory) {
            return this.inFlightHistory;
        }

        this.inFlightHistory = (async () => {
            try {
                const url = new URL(historyEndpoint, window.location.origin);
                const currentVisitorId = this.ensureVisitorId();
                if (currentVisitorId) {
                    url.searchParams.set('visitor_id', currentVisitorId);
                }

                const response = await fetch(url.toString(), {
                    method: 'GET',
                    headers: {
                        Accept: 'application/json',
                    },
                });

                if (!response.ok) {
                    return;
                }

                const payload = await response.json().catch(() => null);
                if (!payload || payload.restored !== true || !Array.isArray(payload.messages) || payload.messages.length === 0) {
                    return;
                }

                if (payload.visitor_id) {
                    this.syncVisitorId(payload.visitor_id);
                }

                const restoredMessages = payload.messages
                    .filter((msg) => ['user', 'assistant'].includes(msg?.role) && typeof msg?.content === 'string')
                    .slice(-this.maxStoredMessages)
                    .map((msg) => {
                        if (msg.role === 'user') {
                            return this.createUserMessage(msg.content);
                        }

                        const actions = Array.isArray(msg.actions) ? msg.actions : [];
                        return this.createAssistantMessage(msg.content, actions, false, actions);
                    });

                if (restoredMessages.length > 0 && !this.messages.some((item) => item?.role === 'user')) {
                    this.messages = restoredMessages;
                    this.pruneMessages();
                    this.persistState(false);
                    this.scrollMessages();
                }
            } catch (error) {
                void error;
            } finally {
                this.inFlightHistory = null;
            }
        })();

        return this.inFlightHistory;
    },

    openPanel() {
        this.panelOpen = true;
        this.sideTabVisible = false;
        this.persistState();
        this.scrollMessages();
        this.$nextTick(() => {
            this.$refs.messageInput?.focus({ preventScroll: true });
        });
    },

    toggleExpand() {
        this.isExpanded = !this.isExpanded;
        this.$nextTick(() => {
            this.scrollMessages();
        });
    },

    handleEscape() {
        if (this.panelOpen && this.isExpanded) {
            this.isExpanded = false;
            return;
        }
        if (this.panelOpen) {
            this.minimize();
        }
    },

    minimize() {
        this.panelOpen = false;
        this.isExpanded = false;
        this.sideTabVisible = false;
        this.persistState();
    },

    startLauncherDrag(event) {
        if (event.pointerType === 'mouse' && event.button !== 0) {
            return;
        }

        const btnEl = this.$refs.launcherBtn || event.currentTarget;
        if (!btnEl) {
            return;
        }

        // Measure strictly the launcher button BEFORE toggling dragging or custom position state
        const rect = btnEl.getBoundingClientRect();
        const originLeft = rect.left;
        const originTop = rect.top;
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        const vh = window.innerHeight || document.documentElement.clientHeight || 800;
        const boxWidth = btnEl.offsetWidth || rect.width || (vw >= 640 ? 190 : 70);
        const boxHeight = btnEl.offsetHeight || rect.height || 68;
        const startClientX = event.clientX;
        const startClientY = event.clientY;
        const margin = 12;

        this.dragMoved = false;
        this.suppressLauncherClick = false;
        let dragStarted = false;

        const onMove = (moveEvent) => {
            const dx = moveEvent.clientX - startClientX;
            const dy = moveEvent.clientY - startClientY;

            if (!dragStarted && Math.hypot(dx, dy) <= 5) {
                return;
            }

            if (!dragStarted) {
                dragStarted = true;
                this.dragMoved = true;
                this.isDraggingLauncher = true;
            }

            const curVw = window.innerWidth || document.documentElement.clientWidth || 1280;
            const curVh = window.innerHeight || document.documentElement.clientHeight || 800;

            this.launcherX = Math.min(Math.max(margin, originLeft + dx), Math.max(margin, curVw - boxWidth - margin));
            this.launcherY = Math.min(Math.max(margin, originTop + dy), Math.max(margin, curVh - boxHeight - margin));
        };

        const endDrag = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', endDrag);
            window.removeEventListener('pointercancel', endDrag);
            window.removeEventListener('blur', endDrag);

            this.isDraggingLauncher = false;

            if (dragStarted) {
                this.suppressLauncherClick = true;
                this.clampLauncherToViewport();
                this.persistLauncherPosition();
                setTimeout(() => {
                    this.suppressLauncherClick = false;
                    this.dragMoved = false;
                }, 80);
            }
        };

        window.addEventListener('pointermove', onMove, { passive: true });
        window.addEventListener('pointerup', endDrag);
        window.addEventListener('pointercancel', endDrag);
        window.addEventListener('blur', endDrag);
    },

    handleLauncherClick(event) {
        if (this.suppressLauncherClick || this.dragMoved) {
            event?.preventDefault();
            event?.stopPropagation();
            this.suppressLauncherClick = false;
            this.dragMoved = false;
            return;
        }

        this.openPanel();
    },

    clampLauncherToViewport() {
        if (!this.launcherHasCustomPos) {
            return;
        }

        const margin = 12;
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        const vh = window.innerHeight || document.documentElement.clientHeight || 800;
        const btnEl = this.$refs.launcherBtn;
        const fallbackW = vw >= 640 ? 190 : 70;
        const boxWidth = btnEl?.offsetWidth || fallbackW;
        const boxHeight = btnEl?.offsetHeight || 68;

        this.launcherX = Math.min(Math.max(margin, this.launcherX), Math.max(margin, vw - boxWidth - margin));
        this.launcherY = Math.min(Math.max(margin, this.launcherY), Math.max(margin, vh - boxHeight - margin));
    },

    persistLauncherPosition() {
        if (!this.launcherHasCustomPos) {
            return;
        }

        try {
            localStorage.setItem(this.launcherPosKey, JSON.stringify({
                x: Math.round(this.launcherX),
                y: Math.round(this.launcherY),
            }));
        } catch (error) {
            void error;
        }
    },

    restoreLauncherPosition() {
        try {
            const raw = localStorage.getItem(this.launcherPosKey);
            if (!raw) {
                return;
            }
            const saved = JSON.parse(raw);
            if (saved && typeof saved === 'object' && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
                this.launcherX = saved.x;
                this.launcherY = saved.y;
                this.clampLauncherToViewport();
                this.$nextTick(() => this.clampLauncherToViewport());
                return;
            }
            localStorage.removeItem(this.launcherPosKey);
        } catch (error) {
            try {
                localStorage.removeItem(this.launcherPosKey);
            } catch (removeErr) {
                void removeErr;
            }
        }
        this.launcherX = null;
        this.launcherY = null;
    },

    onCompositionEnd() {
        this.isComposing = false;
    },

    handleInputKeydown(event) {
        if (!event || event.key !== 'Enter') {
            return;
        }

        if (event.shiftKey) {
            this.$nextTick(() => this.resizeInput(event.target));
            return;
        }

        if (this.isComposing || event.isComposing || event.keyCode === 229) {
            return;
        }

        event.preventDefault();
        if (this.loading || this.streaming || this.inFlightStream) {
            return;
        }
        this.send();
    },

    resizeInput(textarea) {
        if (!textarea) {
            return;
        }
        if (!String(textarea.value || '').trim()) {
            textarea.style.height = '';
            return;
        }
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.min(128, Math.max(44, textarea.scrollHeight))}px`;
    },

    resetInputBox() {
        this.input = '';
        const inputEl = this.$refs.messageInput;
        if (inputEl) {
            inputEl.value = '';
            inputEl.style.height = '';
        }
    },

    hideToSide() {
        this.panelOpen = false;
        this.sideTabVisible = true;
        this.persistState();
    },

    clearConversation() {
        this.stopProgressiveReveal();
        this.messages = [];
        this.persistState(true);
        this.scrollMessages();

        const resetEndpoint = this.config.resetEndpoint || '/ai/showroom-assistant/reset';

        fetch(resetEndpoint, {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': this.config.csrf,
            },
            body: JSON.stringify({
                visitor_id: this.ensureVisitorId(),
            }),
            keepalive: true,
        }).catch(() => {});
    },

    handleContextualAsk(detail = {}) {
        if (detail?.context && typeof detail.context === 'object') {
            this.pageContextOverride = {
                product_slug: detail.context.product_slug || null,
                product_name: detail.context.product_name || null,
            };
        }

        this.activePageContext = this.detectPageContext();
        this.openPanel();

        const prompt = typeof detail?.prompt === 'string' ? detail.prompt.trim() : '';

        if (prompt && !this.loading) {
            this.input = prompt;
            this.send();
        }
    },

    detectPageContext() {
        if (this.pageContextOverride?.product_slug) {
            return {
                product_slug: this.pageContextOverride.product_slug,
                product_name: this.pageContextOverride.product_name || null,
            };
        }

        const contextEl = document.querySelector('[data-ai-page-context]');

        if (contextEl?.dataset?.productSlug) {
            return {
                product_slug: contextEl.dataset.productSlug,
                product_name: contextEl.dataset.productName || null,
            };
        }

        const pathMatch = window.location.pathname.match(/^\/catalog\/([a-z0-9-]+)$/i);

        if (pathMatch) {
            return {
                product_slug: pathMatch[1],
                product_name: null,
            };
        }

        return {
            product_slug: null,
            product_name: null,
        };
    },

    sendSuggestion(prompt) {
        this.input = prompt;
        this.openPanel();
        this.send();
    },

    openImagePicker() {
        this.imageError = null;
        this.$refs.imageInput?.click();
    },

    handleImageSelect(event) {
        this.imageError = null;
        const file = event?.target?.files?.[0];

        if (!file) {
            return;
        }

        const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
        if (!allowedTypes.includes(file.type)) {
            this.imageError = 'Chỉ hỗ trợ ảnh JPG, PNG hoặc WEBP.';
            this.clearSelectedImage();
            return;
        }

        if (file.size > 5 * 1024 * 1024) {
            this.imageError = 'Dung lượng ảnh tối đa 5MB.';
            this.clearSelectedImage();
            return;
        }

        if (this.selectedImagePreview) {
            URL.revokeObjectURL(this.selectedImagePreview);
        }

        this.selectedImage = file;
        this.selectedImageName = file.name;
        this.selectedImagePreview = URL.createObjectURL(file);
    },

    clearSelectedImage() {
        if (this.selectedImagePreview) {
            URL.revokeObjectURL(this.selectedImagePreview);
        }

        this.selectedImage = null;
        this.selectedImagePreview = null;
        this.selectedImageName = null;

        if (this.$refs.imageInput) {
            this.$refs.imageInput.value = '';
        }
    },

    abortStreaming() {
        if (this.abortController) {
            this.abortController.abort();
        }
    },

    buildRequestOptions(message, imageFile, pageContext, acceptHeader = 'application/json') {
        const visitorId = this.ensureVisitorId();

        if (imageFile) {
            const formData = new FormData();
            formData.append('message', message);
            formData.append('image', imageFile);
            if (visitorId) formData.append('visitor_id', visitorId);
            formData.append('page_url', window.location.href);
            if (document.referrer) formData.append('referrer', document.referrer);
            if (pageContext.product_slug) formData.append('product_slug', pageContext.product_slug);
            if (pageContext.product_name) formData.append('product_name', pageContext.product_name);

            return {
                method: 'POST',
                headers: {
                    Accept: acceptHeader,
                    'X-CSRF-TOKEN': config.csrf,
                },
                body: formData,
            };
        }

        return {
            method: 'POST',
            headers: {
                Accept: acceptHeader,
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': config.csrf,
            },
            body: JSON.stringify({
                message,
                visitor_id: visitorId,
                page_url: window.location.href,
                referrer: document.referrer || null,
                product_slug: pageContext.product_slug,
                product_name: pageContext.product_name,
            }),
        };
    },

    updateStreamingAssistantMessage(messageId, text, suggestions = [], finalize = false) {
        const target = this.messages.find((item) => item.id === messageId);
        if (!target) {
            return;
        }

        const normalizedSuggestions = this.normalizeSuggestionList(suggestions);
        const formatted = this.formatAssistantMessage(text, normalizedSuggestions, null);
        const offsetState = this.assignPartOffsets(formatted.blocks);

        target.text = String(text || '');
        target.blocks = offsetState.blocks;
        target.totalChars = offsetState.totalChars;
        target.revealedChars = offsetState.totalChars;

        if (finalize) {
            target.suggestions = normalizedSuggestions;
            target.actions = formatted.actions;
        }
    },

    async send() {
        const rawMessage = this.input.trim();
        const imageFile = this.selectedImage;
        const previewUrl = this.selectedImagePreview;
        const imageName = this.selectedImageName;

        if ((!rawMessage && !imageFile) || this.loading || this.streaming || this.inFlightStream) {
            return;
        }

        this.inFlightStream = true;

        const displayMessage = rawMessage || 'Nhận diện hình ảnh BMW';
        this.syncFromLocalStorage();
        const pageContext = this.detectPageContext();
        this.activePageContext = pageContext;
        this.stopProgressiveReveal();
        this.imageError = null;

        this.messages.push(this.createUserMessage(displayMessage, previewUrl, imageName));
        this.resetInputBox();
        this.$nextTick(() => this.resetInputBox());
        this.selectedImage = null;
        this.selectedImagePreview = null;
        this.selectedImageName = null;
        if (this.$refs.imageInput) {
            this.$refs.imageInput.value = '';
        }

        this.loading = true;
        this.streaming = false;
        this.persistState(true);
        this.scrollMessages();

        let streamAssistantId = null;
        let streamedText = '';

        try {
            if (config.streamEndpoint) {
                this.abortController = new AbortController();
                const streamOptions = this.buildRequestOptions(rawMessage, imageFile, pageContext, 'text/event-stream');
                streamOptions.signal = this.abortController.signal;

                const streamResponse = await fetch(config.streamEndpoint, streamOptions);
                const contentType = streamResponse.headers.get('content-type') || '';

                if (streamResponse.ok && contentType.includes('text/event-stream') && streamResponse.body) {
                    this.streaming = true;
                    const reader = streamResponse.body.getReader();
                    const decoder = new TextDecoder('utf-8');
                    let buffer = '';
                    let receivedDone = false;

                    const processFrame = (frame) => {
                        const lines = frame.split(/\r?\n/);
                        let eventName = 'message';
                        const dataLines = [];

                        for (const line of lines) {
                            if (line.startsWith('event:')) {
                                eventName = line.slice(6).trim();
                            } else if (line.startsWith('data:')) {
                                dataLines.push(line.slice(5).trim());
                            }
                        }

                        if (!dataLines.length) {
                            return;
                        }

                        let data = {};
                        try {
                            data = JSON.parse(dataLines.join('\n'));
                        } catch (e) {
                            return;
                        }

                        if (eventName === 'chunk' && typeof data.delta === 'string') {
                            if (!streamAssistantId) {
                                const placeholder = this.createAssistantMessage('', [], false);
                                this.messages.push(placeholder);
                                streamAssistantId = placeholder.id;
                                this.loading = false;
                            }
                            streamedText += data.delta;
                            this.updateStreamingAssistantMessage(streamAssistantId, streamedText, [], false);
                            this.scrollMessages();
                        } else if (eventName === 'done') {
                            receivedDone = true;
                            if (data.visitor_id) {
                                this.syncVisitorId(data.visitor_id);
                            }
                            const shouldReplace = data.replace_text === true || data.status === 'fallback';
                            const finalAnswer = shouldReplace
                                ? (data.answer || config.fallback)
                                : (data.answer || streamedText || config.fallback);
                            const finalSuggestions = Array.isArray(data.suggestions) ? data.suggestions : [];

                            if (!streamAssistantId) {
                                this.appendAssistantMessage(finalAnswer, finalSuggestions, false);
                            } else {
                                if (shouldReplace) {
                                    streamedText = finalAnswer;
                                }
                                this.updateStreamingAssistantMessage(streamAssistantId, finalAnswer, finalSuggestions, true);
                            }

                            this.loading = false;
                            this.streaming = false;
                            this.pruneMessages();
                            this.persistState(true);
                            this.scrollMessages();
                        }
                    };

                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) {
                            break;
                        }
                        buffer += decoder.decode(value, { stream: true });
                        const frames = buffer.split(/\r?\n\r?\n/);
                        buffer = frames.pop() || '';
                        frames.forEach(processFrame);
                    }

                    if (buffer.trim()) {
                        processFrame(buffer.trim());
                    }

                    if (receivedDone || streamAssistantId) {
                        return;
                    }
                }

                if (streamResponse.status === 429) {
                    const rateLimitPayload = await streamResponse.json().catch(() => ({}));
                    this.appendAssistantMessage(
                        rateLimitPayload.answer || rateLimitPayload.message || config.fallback,
                        [],
                        true,
                    );
                    this.pruneMessages();
                    this.persistState();
                    return;
                }
            }

            const response = await fetch(
                config.endpoint,
                this.buildRequestOptions(rawMessage, imageFile, pageContext, 'application/json'),
            );

            const payload = await response.json().catch(() => ({}));

            if (payload.visitor_id) {
                this.syncVisitorId(payload.visitor_id);
            }

            this.appendAssistantMessage(
                payload.answer || payload.message || config.fallback,
                Array.isArray(payload.suggestions) ? payload.suggestions : [],
                true,
            );
            this.pruneMessages();
            this.persistState();
        } catch (error) {
            if (error?.name === 'AbortError') {
                if (streamAssistantId && streamedText.trim()) {
                    this.updateStreamingAssistantMessage(streamAssistantId, streamedText, [], true);
                }
            } else {
                this.appendAssistantMessage(config.fallback, [], true);
            }
        } finally {
            this.abortController = null;
            this.inFlightStream = false;
            this.streaming = false;
            this.loading = false;
            this.pruneMessages();
            this.persistState(true);
            this.scrollMessages();
        }
    },

    scrollMessages() {
        this.$nextTick(() => {
            if (this.$refs.messages) {
                this.$refs.messages.scrollTop = this.$refs.messages.scrollHeight;
            }
        });
    },

    prefersReducedMotion() {
        return typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    },

    stopProgressiveReveal() {
        if (this.revealTimer) {
            clearInterval(this.revealTimer);
            this.revealTimer = null;
        }

        this.messages.forEach((item) => {
            if (item.role === 'assistant' && Number.isFinite(item.totalChars)) {
                item.revealedChars = item.totalChars;
            }
        });
    },

    appendAssistantMessage(text, suggestions = [], animate = true) {
        const assistantMessage = this.createAssistantMessage(text, suggestions, animate);
        this.messages.push(assistantMessage);

        if (animate && !this.prefersReducedMotion() && assistantMessage.totalChars > 0) {
            this.startProgressiveReveal(assistantMessage.id, assistantMessage.totalChars);
        }
    },

    startProgressiveReveal(messageId, totalChars) {
        const step = Math.max(4, Math.ceil(totalChars / 36));

        this.revealTimer = setInterval(() => {
            const target = this.messages.find((item) => item.id === messageId);

            if (!target) {
                this.stopProgressiveReveal();
                return;
            }

            target.revealedChars = Math.min(totalChars, (target.revealedChars ?? 0) + step);
            this.scrollMessages();

            if (target.revealedChars >= totalChars) {
                this.stopProgressiveReveal();
            }
        }, 18);
    },

    visiblePartText(part, revealedChars) {
        const text = String(part?.text || '');
        const limit = Number.isFinite(revealedChars) ? revealedChars : text.length;
        const start = Number(part?.start ?? 0);

        if (limit <= start) {
            return '';
        }

        return text.slice(0, Math.max(0, limit - start));
    },

    createUserMessage(text, imagePreviewUrl = null, imageName = null) {
        return {
            id: this.messageId(),
            role: 'user',
            text: String(text || ''),
            imagePreviewUrl: imagePreviewUrl || null,
            imageName: imageName || null,
            blocks: [],
            actions: [],
        };
    },

    createAssistantMessage(text, suggestions = [], animate = false, restoredActions = null) {
        const normalizedSuggestions = this.normalizeSuggestionList(suggestions);
        const normalizedRestoredActions = this.normalizeActionList(restoredActions);
        const formatted = this.formatAssistantMessage(text, normalizedSuggestions, normalizedRestoredActions);
        const offsetState = this.assignPartOffsets(formatted.blocks);
        const shouldAnimate = animate && !this.prefersReducedMotion() && offsetState.totalChars > 0;

        return {
            id: this.messageId(),
            role: 'assistant',
            text: String(text || ''),
            suggestions: normalizedSuggestions,
            blocks: offsetState.blocks,
            actions: formatted.actions,
            totalChars: offsetState.totalChars,
            revealedChars: shouldAnimate ? 0 : offsetState.totalChars,
        };
    },

    assignPartOffsets(blocks) {
        let offset = 0;

        const mappedBlocks = blocks.map((block) => {
            if (block.type === 'list') {
                return {
                    ...block,
                    items: (block.items || []).map((item) => ({
                        ...item,
                        parts: (item.parts || []).map((part) => {
                            const text = String(part.text || '');
                            const mapped = { ...part, start: offset, end: offset + text.length };
                            offset += text.length;
                            return mapped;
                        }),
                    })),
                };
            }

            return {
                ...block,
                parts: (block.parts || []).map((part) => {
                    const text = String(part.text || '');
                    const mapped = { ...part, start: offset, end: offset + text.length };
                    offset += text.length;
                    return mapped;
                }),
            };
        });

        return {
            blocks: mappedBlocks,
            totalChars: offset,
        };
    },

    messageId() {
        if (window.crypto?.randomUUID) {
            return window.crypto.randomUUID();
        }

        return `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    },

    ensureVisitorId() {
        try {
            const stored = localStorage.getItem(this.visitorKey);

            if (this.isValidVisitorId(stored)) {
                return stored;
            }

            const generated = window.crypto?.randomUUID
                ? window.crypto.randomUUID()
                : `visitor-${Date.now()}-${Math.random().toString(16).slice(2)}`;

            localStorage.setItem(this.visitorKey, generated);

            return generated;
        } catch (error) {
            return `volatile-${Date.now()}-${Math.random().toString(16).slice(2)}`;
        }
    },

    isValidVisitorId(value) {
        return typeof value === 'string'
            && value.length > 0
            && value.length <= 80
            && /^[A-Za-z0-9._:-]+$/.test(value);
    },

    attachVisitorIdToForms() {
        const visitorId = this.ensureVisitorId();
        const forms = document.querySelectorAll(
            'form[action*="/booking"], form[action*="/accessories/"][action*="/order"]',
        );

        forms.forEach((form) => {
            let input = form.querySelector('input[name="ai_visitor_id"]');

            if (!input) {
                input = document.createElement('input');
                input.type = 'hidden';
                input.name = 'ai_visitor_id';
                input.setAttribute('data-ai-visitor-field', 'true');
                form.appendChild(input);
            }

            input.value = visitorId;
        });
    },

    formatAssistantMessage(text, suggestions = [], restoredActions = []) {
        const extracted = this.extractActions(String(text || ''), suggestions, restoredActions);
        const blocks = this.buildBlocks(extracted.text);

        return {
            blocks: blocks.length ? blocks : [{
                type: 'paragraph',
                parts: [{ type: 'text', text: 'Tôi đã chuẩn bị một số thao tác phù hợp cho bạn.' }],
            }],
            actions: extracted.actions,
        };
    },

    buildBlocks(text) {
        const lines = String(text || '')
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .split('\n');
        const blocks = [];
        let paragraphLines = [];
        let listItems = [];

        const flushParagraph = () => {
            const paragraph = paragraphLines.join(' ').replace(/\s{2,}/g, ' ').trim();

            if (paragraph) {
                blocks.push({
                    type: 'paragraph',
                    parts: this.parseTextParts(paragraph),
                });
            }

            paragraphLines = [];
        };

        const flushList = () => {
            if (listItems.length) {
                blocks.push({
                    type: 'list',
                    items: listItems.map((item) => ({
                        parts: this.parseTextParts(item),
                    })),
                });
            }

            listItems = [];
        };

        lines.forEach((line) => {
            const trimmedLine = line.trim();

            if (!trimmedLine) {
                flushParagraph();
                flushList();
                return;
            }

            const headingMatch = trimmedLine.match(/^#{1,4}\s+(.+)$/);

            if (headingMatch) {
                flushParagraph();
                flushList();
                const headingText = headingMatch[1].replace(/\*{1,2}/g, '').trim();

                if (headingText) {
                    blocks.push({
                        type: 'paragraph',
                        parts: [{ type: 'strong', text: headingText }],
                    });
                }

                return;
            }

            const listMatch = trimmedLine.match(/^([-*\u2022]|\d+[.)])\s+(.+)$/);

            if (listMatch) {
                flushParagraph();
                const itemText = listMatch[2].trim();

                if (itemText) {
                    listItems.push(itemText);
                }

                return;
            }

            flushList();
            paragraphLines.push(trimmedLine);
        });

        flushParagraph();
        flushList();

        return blocks;
    },

    parseTextParts(text) {
        const parts = [];
        const pattern = /(\*\*([^*]+)\*\*)|(__([^_]+)__)|(\[([^\]]{0,120})\]\s*\(\s*((?:[^()\n]|\([^()\n]*\))*)\s*\))/g;
        let cursor = 0;
        let match;

        while ((match = pattern.exec(text)) !== null) {
            if (match.index > cursor) {
                parts.push({ type: 'text', text: text.slice(cursor, match.index) });
            }

            if (match[2] || match[4]) {
                parts.push({ type: 'strong', text: match[2] || match[4] });
            } else if (match[6] !== undefined) {
                const label = match[6].replace(/\*{1,2}/g, '').trim();
                const rawHref = String(match[7] || '').trim();
                const url = rawHref ? this.internalLink(rawHref) : null;

                if (label && url) {
                    parts.push({ type: 'link', text: label, url });
                } else if (label) {
                    parts.push({ type: 'strong', text: label });
                }
            }

            cursor = pattern.lastIndex;
        }

        if (cursor < text.length) {
            parts.push({ type: 'text', text: text.slice(cursor) });
        }

        return parts.length ? parts : [{ type: 'text', text }];
    },

    normalizeActionLabelKey(label) {
        return String(label || '').replace(/\s+/g, ' ').trim().toLowerCase();
    },

    isMoreSpecificActionUrl(candidateUrl, existingUrl) {
        const cand = String(candidateUrl || '');
        const exist = String(existingUrl || '');
        if (cand.includes('product_id=') && !exist.includes('product_id=')) {
            return true;
        }
        if (cand.includes('?') && !exist.includes('?')) {
            return true;
        }
        return false;
    },

    extractActions(text, suggestions = [], restoredActions = []) {
        const actions = [];
        let cleanedText = String(text || '');

        const addAction = (href, fallbackLabel = '', overrides = null, preferOverrides = false) => {
            const url = this.internalLink(href);

            if (!url) {
                return null;
            }

            const canon = this.canonicalActionUrl(url);
            const meta = this.actionMeta(url, fallbackLabel, overrides);
            const kindKey = String(meta.kind || 'link').trim().toLowerCase();
            const typeUrlKey = `${kindKey}|${canon}`;
            const labelKey = this.normalizeActionLabelKey(meta.label);

            const existingIndex = actions.findIndex((action) => (
                action.canon === canon
                || action.typeUrlKey === typeUrlKey
                || (labelKey && action.labelKey === labelKey)
            ));

            if (existingIndex !== -1) {
                const existing = actions[existingIndex];
                if (preferOverrides || this.isMoreSpecificActionUrl(url, existing.url)) {
                    actions[existingIndex] = {
                        canon,
                        typeUrlKey,
                        labelKey,
                        label: meta.label,
                        subtitle: meta.subtitle,
                        kind: meta.kind,
                        url,
                    };
                    return url;
                }

                return existing.url || url;
            }

            actions.push({
                canon,
                typeUrlKey,
                labelKey,
                label: meta.label,
                subtitle: meta.subtitle,
                kind: meta.kind,
                url,
            });

            return url;
        };

        if (Array.isArray(restoredActions)) {
            restoredActions.forEach((action) => {
                addAction(action?.url, action?.label || '', action, true);
            });
        }

        cleanedText = cleanedText.replace(/\[([^\]]{0,120})\]\s*\(\s*((?:[^()\n]|\([^()\n]*\))*)\s*\)/g, (match, rawLabel, rawHref) => {
            const label = String(rawLabel || '').replace(/\*{1,2}/g, '').trim();

            if (!label) {
                return '';
            }

            const trimmedHref = String(rawHref || '').trim();
            if (!trimmedHref) {
                const lowerLabel = label.toLowerCase();
                if (/bảo dưỡng|bao duong|detailing|ceramic|rửa xe|rua xe|chăm sóc|cham soc|ista|dịch vụ|dich vu/i.test(lowerLabel)) {
                    const serviceUrl = addAction('/booking?type=maintenance', label);
                    return serviceUrl ? `[${label}](${serviceUrl})` : `**${label}**`;
                }
                return `**${label}**`;
            }

            const validUrl = addAction(trimmedHref, label);

            return validUrl ? `[${label}](${validUrl})` : `**${label}**`;
        });

        cleanedText = cleanedText.replace(/\[\s*\]\s*\(\s*\)/g, '');

        cleanedText = cleanedText.replace(/\[([^\[\]\n]{1,120})\]\(\s*[^()\n]*$/g, (match, rawLabel) => {
            const label = String(rawLabel || '').replace(/\*{1,2}/g, '').trim();
            return label ? `**${label}**` : '';
        });

        if (/\[[^\[\]\n]*$/.test(cleanedText)) {
            cleanedText = cleanedText
                .replace(/\[[^\[\]\n]*$/, '')
                .replace(/(?:[,:;\-–(]+|\s+(?:và|hoặc|với|cùng|như|tại|ở|về|cho|trên|theo|của))\s*$/i, '')
                .trim();
            if (cleanedText && !/[.!?…»"')]$/.test(cleanedText)) {
                cleanedText += '.';
            }
        }

        const boldTokens = cleanedText.match(/\*\*/g) || [];
        if (boldTokens.length % 2 === 1) {
            cleanedText = cleanedText.replace(/\*\*([^*]*)$/, '$1');
        }

        const backtickTokens = cleanedText.replace(/```/g, '').match(/`/g) || [];
        if (backtickTokens.length % 2 === 1) {
            cleanedText = cleanedText.replace(/`([^`]*)$/, '$1');
        }

        cleanedText = cleanedText.replace(/(^|[\s("'\[])(\/(?!\/)[^\s<>()]+)/g, (match, prefix, rawHref) => {
            const trailing = rawHref.match(/[.,;:!?]+$/)?.[0] || '';
            const cleanHref = trailing ? rawHref.slice(0, -trailing.length) : rawHref;

            if (addAction(cleanHref)) {
                return prefix.trimEnd() ? prefix : '';
            }

            return `${prefix}${cleanHref}${trailing}`;
        });

        suggestions.forEach((suggestion) => {
            addAction(suggestion?.url, suggestion?.label, suggestion, true);
        });

        const prioritizedActions = this.prioritizeAndLimitActions(
            actions.map(({ label, subtitle, kind, url }) => ({ label, subtitle, kind, url })),
            4,
        );

        if (prioritizedActions.length > 0) {
            cleanedText = cleanedText
                .replace(
                    /(?:Quý khách có thể|Bạn có thể|Có thể)?\s*(?:tìm hiểu thêm|xem thêm chi tiết|xem chi tiết|tham khảo thêm|truy cập)\s*(?:tại đây|ở đây|tại liên kết|qua liên kết|bên dưới)?\s*[:\-–]+\s*(?=\n|$)/gim,
                    '',
                )
                .replace(/[:\-–]\s*[.,]?\s*$/gm, '.');
        }

        return {
            text: cleanedText
                .replace(/[ \t]+\n/g, '\n')
                .replace(/\n{3,}/g, '\n\n')
                .replace(/[ \t]{2,}/g, ' ')
                .trim(),
            actions: prioritizedActions,
        };
    },

    actionMeta(url, fallbackLabel = '', overrides = null) {
        const value = String(url || '');
        const label = this.actionLabel(value, fallbackLabel);
        const customSubtitle = String(overrides?.subtitle || '').trim();
        const customKind = String(overrides?.kind || '').trim();

        const make = (defaultSubtitle, defaultKind) => ({
            label,
            subtitle: customSubtitle || defaultSubtitle,
            kind: customKind || defaultKind,
            url: value,
        });

        if (value.startsWith('/accessories/') && value.endsWith('/order')) {
            return make('PHỤ KIỆN CHÍNH HÃNG', 'accessory');
        }

        if (value.startsWith('/booking')) {
            const type = new URL(value, window.location.origin).searchParams.get('type');

            if (type === 'test_drive' || type === 'test') {
                return make('Trải nghiệm thực tế', 'booking');
            }

            if (type === 'quote') {
                return make('Tư vấn tài chính', 'quote');
            }

            if (['service', 'maintenance', 'detailing', 'car_wash'].includes(type)) {
                return make('Xưởng dịch vụ BMW', 'service');
            }

            if (type === 'trade_in') {
                return make('BMW Certified Trade-In', 'booking');
            }

            return make('Showroom BMW', 'booking');
        }

        if (value.startsWith('/tra-cuu')) {
            return make('Cổng khách hàng BMW', 'portal');
        }

        if (value.startsWith('/compare')) {
            return make('Bảng đối chiếu thông số', 'compare');
        }

        if (value.startsWith('/tim-hieu-them/')) {
            return make('BÀI VIẾT & ƯU ĐÃI', 'article');
        }

        if (value.startsWith('/tim-hieu-them') || value.startsWith('/offers')) {
            return make('Chương trình ưu đãi', 'offer');
        }

        if (value.startsWith('/catalog?type=motorbike')) {
            return make('BMW Motorrad', 'catalog');
        }

        if (value.startsWith('/catalog/')) {
            return make('HỒ SƠ SẢN PHẨM', 'product');
        }

        if (value.startsWith('/accessories')) {
            return make('Phụ kiện chính hãng', 'accessory');
        }

        if (value.startsWith('/catalog')) {
            return make('Danh mục Showroom', 'catalog');
        }

        return make('Showroom BMW', 'link');
    },

    actionLabel(url, fallbackLabel = '') {
        const value = String(url || '');
        const fallback = String(fallbackLabel || '').replace(/\s+/g, ' ').trim();
        const genericLabels = [
            'tại đây',
            'tai day',
            'ở đây',
            'o day',
            'xem chi tiết',
            'xem chi tiet',
            'chi tiết',
            'chi tiet',
            'đọc bài viết',
            'doc bai viet',
            'tìm hiểu thêm',
            'tim hieu them',
            'liên kết',
            'lien ket',
            'mở liên kết',
            'mo lien ket',
        ];
        const isConcrete = (text) => Boolean(text) && !genericLabels.includes(text.toLowerCase());

        if (value.startsWith('/accessories/') && value.endsWith('/order')) {
            const cleanAccessory = fallback.replace(/^Đặt\s+phụ\s+kiện\s+/i, '').trim();

            return isConcrete(cleanAccessory) && cleanAccessory.toLowerCase() !== 'đặt phụ kiện'
                ? cleanAccessory
                : 'Đặt phụ kiện';
        }

        if (value.startsWith('/booking')) {
            const type = new URL(value, window.location.origin).searchParams.get('type');

            if (type === 'test_drive' || type === 'test') {
                return 'Đặt lịch lái thử';
            }

            if (type === 'quote') {
                return 'Nhận báo giá';
            }

            if (['service', 'maintenance', 'detailing', 'car_wash'].includes(type)) {
                return 'Đặt lịch dịch vụ';
            }

            if (type === 'trade_in') {
                return 'Đặt lịch thẩm định xe';
            }

            return 'Đặt lịch tư vấn';
        }

        if (value.startsWith('/tra-cuu')) {
            return 'Tra cứu hồ sơ & trả góp';
        }

        if (value.startsWith('/compare')) {
            return isConcrete(fallback) && fallback.toLowerCase() !== 'mở so sánh xe'
                ? fallback
                : 'So sánh xe';
        }

        if (value.startsWith('/tim-hieu-them/')) {
            return isConcrete(fallback) ? fallback : 'Đọc bài viết';
        }

        if (value.startsWith('/tim-hieu-them')) {
            return 'Xem ưu đãi';
        }

        if (value.startsWith('/catalog?type=motorbike')) {
            return 'Xem BMW Motorrad';
        }

        if (value.startsWith('/catalog/')) {
            const cleanVehicle = fallback.replace(/^Xem\s+/i, '').trim();

            return isConcrete(cleanVehicle) ? cleanVehicle : 'Xem chi tiết';
        }

        if (value.startsWith('/accessories')) {
            return 'Xem phụ kiện';
        }

        if (value.startsWith('/catalog')) {
            return 'Xem danh mục';
        }

        return fallback || 'Mở liên kết';
    },

    canonicalActionUrl(href) {
        const value = String(href || '').trim();

        if (!value || value === '/') {
            return '/';
        }

        try {
            const parsed = new URL(value, window.location.origin);
            const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';

            return `${cleanPath}${parsed.search}`;
        } catch (error) {
            return value.replace(/\/+$/, '') || '/';
        }
    },

    internalLink(href) {
        const value = String(href || '').trim();
        const lowered = value.toLowerCase();

        if (
            !value
            || value === '#'
            || value.startsWith('#')
            || value.startsWith('//')
            || value.includes('\n')
            || lowered.startsWith('javascript:')
            || lowered.startsWith('data:')
            || lowered.startsWith('vbscript:')
        ) {
            return null;
        }

        if (value.startsWith('/') && !value.startsWith('/\\')) {
            return value;
        }

        try {
            const url = new URL(value, window.location.origin);

            return url.origin === window.location.origin
                ? `${url.pathname}${url.search}${url.hash}`
                : null;
        } catch (error) {
            return null;
        }
    },

    actionPriority(action) {
        const url = String(action?.url || '');

        if (url.startsWith('/catalog/') || (url.startsWith('/accessories/') && url.endsWith('/order'))) {
            return 1;
        }

        if (url.startsWith('/compare')) {
            return 2;
        }

        if (url.startsWith('/booking') && url.includes('type=test_drive')) {
            return 3;
        }

        if (url.startsWith('/booking') && url.includes('type=quote')) {
            return 4;
        }

        if (url.startsWith('/tim-hieu-them/')) {
            return 5;
        }

        if (url.startsWith('/offers') || url.startsWith('/tim-hieu-them')) {
            return 6;
        }

        if (url.startsWith('/booking')) {
            return 7;
        }

        return 8;
    },

    prioritizeAndLimitActions(actions = [], limit = 4) {
        return actions
            .map((action, index) => ({ action, index, priority: this.actionPriority(action) }))
            .sort((a, b) => (a.priority - b.priority) || (a.index - b.index))
            .slice(0, limit)
            .map(({ action }) => action);
    },

    normalizeSuggestionList(items = []) {
        if (!Array.isArray(items)) {
            return [];
        }

        const unique = [];

        items.forEach((item) => {
            const url = this.internalLink(item?.url);
            const canon = url ? this.canonicalActionUrl(url) : null;
            if (!url) {
                return;
            }

            const resolvedLabel = String(item?.label || this.actionLabel(url)).trim();
            const labelKey = this.normalizeActionLabelKey(resolvedLabel);
            const kindKey = String(item?.kind || 'link').trim().toLowerCase();
            const typeUrlKey = `${kindKey}|${canon}`;

            if (unique.some((entry) => (
                this.canonicalActionUrl(entry.url) === canon
                || `${String(entry.kind || 'link').trim().toLowerCase()}|${this.canonicalActionUrl(entry.url)}` === typeUrlKey
                || (labelKey && this.normalizeActionLabelKey(entry.label) === labelKey)
            ))) {
                return;
            }

            const normalized = {
                label: resolvedLabel,
                url,
            };

            if (item?.subtitle) {
                normalized.subtitle = String(item.subtitle).trim();
            }

            if (item?.kind) {
                normalized.kind = String(item.kind).trim();
            }

            unique.push(normalized);
        });

        return unique.slice(0, 6);
    },

    normalizeActionList(items = []) {
        if (!Array.isArray(items)) {
            return [];
        }

        const unique = [];

        items.forEach((item) => {
            const url = this.internalLink(item?.url);
            const canon = url ? this.canonicalActionUrl(url) : null;
            if (!url) {
                return;
            }

            const meta = this.actionMeta(url, item?.label || '', item);
            const labelKey = this.normalizeActionLabelKey(meta.label);
            const kindKey = String(item?.kind || meta.kind || 'link').trim().toLowerCase();
            const typeUrlKey = `${kindKey}|${canon}`;

            const existingIdx = unique.findIndex((entry) => (
                this.canonicalActionUrl(entry.url) === canon
                || `${String(entry.kind || 'link').trim().toLowerCase()}|${this.canonicalActionUrl(entry.url)}` === typeUrlKey
                || (labelKey && this.normalizeActionLabelKey(entry.label) === labelKey)
            ));

            if (existingIdx !== -1) {
                if (this.isMoreSpecificActionUrl(url, unique[existingIdx].url)) {
                    unique[existingIdx] = {
                        label: meta.label,
                        subtitle: String(item?.subtitle || meta.subtitle || 'BMW Showroom').trim(),
                        kind: String(item?.kind || meta.kind || 'link').trim(),
                        url,
                    };
                }
                return;
            }

            unique.push({
                label: meta.label,
                subtitle: String(item?.subtitle || meta.subtitle || 'BMW Showroom').trim(),
                kind: String(item?.kind || meta.kind || 'link').trim(),
                url,
            });
        });

        return this.prioritizeAndLimitActions(unique, 4);
    },

    restoreState() {
        try {
            const saved = JSON.parse(localStorage.getItem(this.stateKey) || 'null');

            if (!saved || typeof saved !== 'object') {
                return;
            }

            this.panelOpen = saved.mode === 'panel';
            this.sideTabVisible = saved.mode === 'hidden';

            if (Array.isArray(saved.messages)) {
                this.messages = saved.messages
                    .filter((message) => ['assistant', 'user'].includes(message?.role) && typeof message?.text === 'string')
                    .slice(-this.maxStoredMessages)
                    .map((message) => {
                        if (message.role === 'user') {
                            return this.createUserMessage(message.text, null, message.imageName || null);
                        }

                        const savedSuggestions = this.normalizeSuggestionList(message.suggestions || []);
                        const savedActions = this.normalizeActionList(message.actions || []);

                        return this.createAssistantMessage(
                            message.text,
                            savedSuggestions,
                            false,
                            savedActions,
                        );
                    });
            }
        } catch (error) {
            this.panelOpen = false;
            this.sideTabVisible = false;
            this.messages = [];
        }
    },

    persistState(broadcast = true) {
        try {
            localStorage.setItem(this.stateKey, JSON.stringify({
                mode: this.sideTabVisible ? 'hidden' : (this.panelOpen ? 'panel' : 'launcher'),
                messages: this.messages.slice(-this.maxStoredMessages).map((message) => {
                    if (message.role === 'user') {
                        return {
                            role: 'user',
                            text: this.safeStoredText(message.text),
                            imageName: message.imageName ? String(message.imageName).slice(0, 80) : null,
                        };
                    }

                    return {
                        role: 'assistant',
                        text: this.safeStoredText(message.text),
                        suggestions: this.normalizeSuggestionList(message.suggestions || []),
                        actions: this.normalizeActionList(message.actions || []),
                    };
                }),
            }));

            if (broadcast) {
                this.broadcastSync();
            }
        } catch (error) {
            void error;
        }
    },

    clearLegacyState() {
        try {
            this.legacyStateKeys.forEach((key) => localStorage.removeItem(key));
        } catch (error) {
            void error;
        }
    },

    pruneMessages() {
        if (this.messages.length <= this.maxStoredMessages) {
            return;
        }

        this.messages = this.messages.slice(-this.maxStoredMessages);
    },

    safeStoredText(text) {
        return String(text || '')
            .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email hidden]')
            .replace(/(?:\+?84|0)(?:[\s.-]?\d){8,10}/g, '[contact hidden]')
            .slice(0, 1400);
    },
    };
};

window.bmwPromotionCampaign = (configScriptId = 'bmw-promotion-campaign-config') => {
    let parsed = {};
    const configEl = document.getElementById(configScriptId);

    if (configEl) {
        try {
            parsed = JSON.parse(configEl.textContent || '{}');
        } catch {
            parsed = {};
        }
    }

    const initialAudience = parsed.audience || 'all';
    const initialOnlyCompleted = initialAudience === 'completed' || Boolean(parsed.onlyCompleted);
    const initialTemplates = Array.isArray(parsed.templates) ? parsed.templates : [];
    const initialSelectedRecipients = Array.isArray(parsed.initialSelectedRecipients)
        ? parsed.initialSelectedRecipients
        : [];

    return {
        audience: initialAudience,
        productId: parsed.productId ? String(parsed.productId) : '',
        onlyCompleted: initialOnlyCompleted,
        records: Array.isArray(parsed.records) ? parsed.records : [],
        templates: initialTemplates,
        selectedTemplateCode: '',
        offerTitle: parsed.offerTitle || '',
        offerContent: parsed.offerContent || '',
        suggestionsUrl: parsed.suggestionsUrl || '',
        searchQuery: '',
        suggestions: [],
        suggestionsOpen: false,
        suggestionsLoading: false,
        selectedRecipients: initialSelectedRecipients,
        _abortCtrl: null,

        async fetchPurchasedSuggestions() {
            if (!this.suggestionsUrl || typeof fetch !== 'function') {
                return;
            }

            if (this._abortCtrl) {
                this._abortCtrl.abort();
            }
            this._abortCtrl = new AbortController();
            this.suggestionsLoading = true;

            try {
                const url = new URL(this.suggestionsUrl, window.location.origin);
                if (this.searchQuery.trim() !== '') {
                    url.searchParams.set('q', this.searchQuery.trim());
                }

                const res = await fetch(url.toString(), {
                    method: 'GET',
                    headers: { Accept: 'application/json' },
                    signal: this._abortCtrl.signal,
                });

                if (!res.ok) {
                    this.suggestions = [];
                    this.suggestionsOpen = false;
                    return;
                }

                const payload = await res.json().catch(() => []);
                const list = Array.isArray(payload)
                    ? payload
                    : (Array.isArray(payload?.suggestions) ? payload.suggestions : []);

                this.suggestions = list;
                this.suggestionsOpen = true;
            } catch (err) {
                if (err?.name !== 'AbortError') {
                    this.suggestions = [];
                    this.suggestionsOpen = false;
                }
            } finally {
                this.suggestionsLoading = false;
            }
        },

        isRecipientSelected(email) {
            const norm = String(email || '').trim().toLowerCase();
            return this.selectedRecipients.some((item) => String(item.email || '').trim().toLowerCase() === norm);
        },

        selectRecipientChip(item) {
            if (!item || !item.email) {
                return;
            }
            const norm = String(item.email).trim().toLowerCase();
            if (!this.isRecipientSelected(norm)) {
                this.selectedRecipients.push({
                    key: item.key || norm,
                    name: item.name || 'Quý khách',
                    email: norm,
                    phone: item.phone || '',
                    vehicle_label: item.vehicle_label || 'Các dòng xe BMW',
                    purchase_badge: item.purchase_badge || 'Khách đã mua hàng',
                });
            }
            this.searchQuery = '';
            this.suggestionsOpen = false;
        },

        removeRecipientChip(email) {
            const norm = String(email || '').trim().toLowerCase();
            this.selectedRecipients = this.selectedRecipients.filter(
                (item) => String(item.email || '').trim().toLowerCase() !== norm
            );
        },

        clearSelectedRecipients() {
            this.selectedRecipients = [];
            this.searchQuery = '';
            this.suggestionsOpen = false;
        },

        applyEmailTemplate(code) {
            const targetCode = typeof code === 'string' ? code : this.selectedTemplateCode;
            this.selectedTemplateCode = targetCode || '';
            if (!this.selectedTemplateCode) {
                return;
            }
            const tpl = this.templates.find((item) => item.code === this.selectedTemplateCode);
            if (!tpl) {
                return;
            }
            this.offerTitle = tpl.subject || '';
            this.offerContent = tpl.body_content || '';
            if (tpl.category === 'installment') {
                this.audience = 'installment';
                this.onlyCompleted = false;
            }
        },

        onAudienceChange() {
            if (this.audience === 'completed') {
                this.onlyCompleted = true;
            } else if (this.audience === 'all' || this.audience === 'installment') {
                this.onlyCompleted = false;
            }
        },

        onProductChange() {
            if (this.productId !== '' && this.audience === 'all') {
                this.audience = 'by_product';
            } else if (this.productId === '' && this.audience === 'by_product') {
                this.audience = this.onlyCompleted ? 'completed' : 'all';
            }
        },

        onOnlyCompletedChange() {
            if (!this.onlyCompleted && this.audience === 'completed') {
                this.audience = this.productId !== '' ? 'by_product' : 'all';
            }
        },

        get requireCompleted() {
            return this.audience === 'completed' || this.onlyCompleted;
        },

        get requireInstallment() {
            return this.audience === 'installment';
        },

        get matchedRecipients() {
            if (this.selectedRecipients.length > 0) {
                return this.selectedRecipients.map((chip, idx) => ({
                    key: chip.key || chip.email || `chip-${idx}`,
                    name: chip.name || 'Quý khách',
                    email: chip.email || '',
                    vehicle: chip.vehicle_label || chip.purchase_badge || 'Khách đã mua hàng',
                    completed: true,
                    has_installment: false,
                }));
            }

            if (this.audience === 'by_product' && !this.productId) {
                return [];
            }

            const selectedProduct = this.productId !== '' ? Number(this.productId) : null;
            const seenKeys = new Set();
            const matched = [];

            for (const row of this.records) {
                if (this.requireInstallment && !row.has_installment) {
                    continue;
                }

                if (this.requireCompleted && !row.completed) {
                    continue;
                }

                if (selectedProduct !== null && Number(row.product_id) !== selectedProduct) {
                    continue;
                }

                if (seenKeys.has(row.key)) {
                    continue;
                }

                seenKeys.add(row.key);
                matched.push({
                    key: row.key,
                    name: row.name || 'Quý khách',
                    email: row.email || '',
                    vehicle: row.vehicle || 'Các dòng xe BMW',
                    completed: Boolean(row.completed),
                    has_installment: Boolean(row.has_installment),
                });
            }

            return matched;
        },

        get matchedCount() {
            return this.matchedRecipients.length;
        },

        get previewRecipients() {
            return this.matchedRecipients.slice(0, 5);
        },
    };
};

window.bmwAdminSidebarShell = () => ({
    sidebarOpen: false,
    collapsed: false,
    width: 256,
    resizing: false,
    _moveHandler: null,
    _upHandler: null,

    init() {
        try {
            this.collapsed = localStorage.getItem('bmw_admin_sidebar_collapsed') === '1';
            const saved = parseInt(localStorage.getItem('bmw_admin_sidebar_width') || '256', 10);
            this.width = Number.isFinite(saved) ? Math.min(360, Math.max(200, saved)) : 256;
        } catch {
            this.collapsed = false;
            this.width = 256;
        }
        this.applySidebarState();

        if (typeof window !== 'undefined') {
            window.addEventListener('resize', () => {
                if (window.innerWidth < 1024 && this.sidebarOpen) {
                    this.sidebarOpen = false;
                }
            });
        }
    },

    applySidebarState() {
        const clamped = Math.min(360, Math.max(200, Number(this.width) || 256));
        this.width = clamped;
        document.documentElement.style.setProperty('--admin-sidebar-w', `${clamped}px`);
        if (this.collapsed) {
            document.documentElement.dataset.sidebarCollapsed = 'true';
        } else {
            delete document.documentElement.dataset.sidebarCollapsed;
        }
    },

    toggleCollapse() {
        this.collapsed = !this.collapsed;
        try {
            localStorage.setItem('bmw_admin_sidebar_collapsed', this.collapsed ? '1' : '0');
        } catch {}
        this.applySidebarState();
    },

    resetWidth() {
        this.width = 256;
        this.collapsed = false;
        try {
            localStorage.setItem('bmw_admin_sidebar_width', '256');
            localStorage.setItem('bmw_admin_sidebar_collapsed', '0');
        } catch {}
        this.applySidebarState();
    },

    startResize(event) {
        if (this.collapsed) {
            return;
        }
        this.resizing = true;
        document.documentElement.classList.add('admin-sidebar-resizing');

        const startX = event.clientX;
        const startWidth = this.width;

        this._moveHandler = (moveEvent) => {
            const nextWidth = Math.min(360, Math.max(200, Math.round(startWidth + (moveEvent.clientX - startX))));
            this.width = nextWidth;
            document.documentElement.style.setProperty('--admin-sidebar-w', `${nextWidth}px`);
        };

        this._upHandler = () => {
            this.resizing = false;
            document.documentElement.classList.remove('admin-sidebar-resizing');
            try {
                localStorage.setItem('bmw_admin_sidebar_width', String(this.width));
            } catch {}
            window.removeEventListener('mousemove', this._moveHandler);
            window.removeEventListener('mouseup', this._upHandler);
            this._moveHandler = null;
            this._upHandler = null;
        };

        window.addEventListener('mousemove', this._moveHandler);
        window.addEventListener('mouseup', this._upHandler);
    },
});

window.bmwCustomerQuickEmail = (configScriptId = 'bmw-quick-email-config') => {
    let parsed = {};
    const configEl = document.getElementById(configScriptId);
    if (configEl) {
        try {
            parsed = JSON.parse(configEl.textContent || '{}');
        } catch {
            parsed = {};
        }
    }

    return {
        templates: parsed.templates && typeof parsed.templates === 'object' ? parsed.templates : {},
        baseVars: parsed.baseVars && typeof parsed.baseVars === 'object' ? parsed.baseVars : {},
        planVars: parsed.planVars && typeof parsed.planVars === 'object' ? parsed.planVars : {},
        selectedTemplateId: parsed.selectedTemplateId ? String(parsed.selectedTemplateId) : '',
        selectedPlanId: parsed.selectedPlanId ? String(parsed.selectedPlanId) : '',
        subjectOverride: parsed.subjectOverride ? String(parsed.subjectOverride) : '',
        bodyOverride: parsed.bodyOverride ? String(parsed.bodyOverride) : '',

        init() {
            this.$watch('selectedTemplateId', () => this.loadSelectedTemplate());
            this.$watch('selectedPlanId', () => {
                if (this.selectedTemplateId) {
                    this.loadSelectedTemplate();
                }
            });
        },

        activeVars() {
            const extra = this.selectedPlanId && this.planVars[String(this.selectedPlanId)]
                ? this.planVars[String(this.selectedPlanId)]
                : {};
            return { ...this.baseVars, ...extra };
        },

        interpolate(text) {
            if (!text) {
                return '';
            }
            const vars = this.activeVars();
            return String(text).replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, k) => (
                vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''
            ));
        },

        loadSelectedTemplate() {
            const tpl = this.templates[String(this.selectedTemplateId)];
            if (!tpl) {
                return;
            }
            this.subjectOverride = this.interpolate(tpl.subject || '');
            this.bodyOverride = this.interpolate(tpl.body_content || '');
        },
    };
};

window.bmwEmailTemplateForm = (configScriptId = 'bmw-email-template-form-config') => {
    let parsed = {};
    const configEl = document.getElementById(configScriptId);
    if (configEl) {
        try {
            parsed = JSON.parse(configEl.textContent || '{}');
        } catch {
            parsed = {};
        }
    }

    return {
        form: {
            name: parsed.name || '',
            code: parsed.code || '',
            category: parsed.category || 'promotion',
            status: parsed.status || 'active',
            subject: parsed.subject || '',
            eyebrow: parsed.eyebrow || 'BMW Client Relations',
            heading: parsed.heading || '',
            body_content: parsed.body_content || '',
            highlight_title: parsed.highlight_title || '',
            highlight_content: parsed.highlight_content || '',
            cta_label: parsed.cta_label || '',
            cta_url: parsed.cta_url || '',
            accent_color: parsed.accent_color || '#1C69D4',
            samples: parsed.samples && typeof parsed.samples === 'object' ? parsed.samples : {},
            categories: parsed.categories && typeof parsed.categories === 'object' ? parsed.categories : {},
        },
        activeTarget: 'body_content',

        interpolate(text) {
            if (!text) {
                return '';
            }
            return String(text).replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, key) => (
                this.form.samples[key] || ''
            ));
        },

        insertVariable(token) {
            const key = this.activeTarget || 'body_content';
            const snippet = `\u007B\u007B${token}\u007D\u007D`;
            const current = this.form[key] || '';
            this.form[key] = current + (current && !current.endsWith(' ') ? ' ' : '') + snippet;
        },

        previewParagraphs() {
            const rendered = this.interpolate(this.form.body_content);
            return rendered.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
        },
    };
};

window.bmwCustomSelect = (initialConfig = null) => ({
    open: false,
    selected: initialConfig?.initial !== undefined && initialConfig?.initial !== null ? String(initialConfig.initial) : '',
    optionsList: [],
    disabledState: false,
    wireModel: initialConfig?.wireModel || null,
    wireLive: initialConfig?.wireLive !== false,
    wireAction: initialConfig?.wireAction || null,
    wireRecordId: initialConfig?.wireRecordId ?? null,
    autoSubmit: Boolean(initialConfig?.autoSubmit),
    placeholder: initialConfig?.placeholder || 'Chọn một mục...',
    panelStyle: 'top: 0px; left: 0px; width: 220px;',
    _observer: null,

    init() {
        if (!initialConfig && this.$root?.dataset?.config) {
            try {
                const cfg = JSON.parse(this.$root.dataset.config);
                if (cfg.initial !== undefined && cfg.initial !== null) {
                    this.selected = String(cfg.initial);
                }
                this.wireModel = cfg.wireModel || null;
                this.wireLive = cfg.wireLive !== false;
                this.wireAction = cfg.wireAction || null;
                this.wireRecordId = cfg.wireRecordId ?? null;
                this.autoSubmit = Boolean(cfg.autoSubmit);
                this.placeholder = cfg.placeholder || 'Chọn một mục...';
            } catch {
                // Ignore invalid dataset config
            }
        }

        this.syncFromDataset();

        if (typeof MutationObserver !== 'undefined' && this.$root) {
            this._observer = new MutationObserver((mutations) => {
                for (const mutation of mutations) {
                    if (mutation.attributeName === 'data-options' || mutation.attributeName === 'data-disabled') {
                        this.syncFromDataset();
                    } else if (mutation.attributeName === 'data-value' && !this.wireModel) {
                        const nextVal = this.$root?.dataset?.value;
                        if (nextVal !== undefined && String(nextVal) !== String(this.selected)) {
                            this.selected = String(nextVal);
                        }
                    }
                }
            });
            this._observer.observe(this.$root, {
                attributes: true,
                attributeFilter: ['data-options', 'data-disabled', 'data-value'],
            });
        }

        if (this.wireModel && this.$wire) {
            const currentWireVal = this.$wire.get(this.wireModel);
            if (currentWireVal !== undefined && currentWireVal !== null) {
                this.selected = String(currentWireVal);
            }

            if (typeof this.$wire.$watch === 'function') {
                this.$wire.$watch(this.wireModel, (newVal) => {
                    this.selected = newVal !== undefined && newVal !== null ? String(newVal) : '';
                });
            }
        }
    },

    destroy() {
        this.open = false;
        if (this._observer) {
            this._observer.disconnect();
            this._observer = null;
        }
    },

    syncFromDataset() {
        this.disabledState = this.$root?.dataset?.disabled === 'true';

        const raw = this.$root?.dataset?.options;
        if (!raw) {
            this.optionsList = [];
            return;
        }

        try {
            const parsed = JSON.parse(raw);
            this.optionsList = Array.isArray(parsed) ? parsed : [];
        } catch {
            this.optionsList = [];
        }
    },

    get groups() {
        return this.optionsList;
    },

    get flatOptions() {
        const list = [];
        for (const item of this.optionsList) {
            if (item && item.type === 'group' && Array.isArray(item.options)) {
                for (const sub of item.options) {
                    list.push({
                        value: String(sub.value ?? ''),
                        label: String(sub.label ?? ''),
                    });
                }
            } else if (item) {
                list.push({
                    value: String(item.value ?? ''),
                    label: String(item.label ?? ''),
                });
            }
        }
        return list;
    },

    get selectedLabel() {
        const current = String(this.selected ?? '');
        const found = this.flatOptions.find((opt) => opt.value === current);
        if (found) {
            return found.label;
        }

        const emptyFound = this.flatOptions.find((opt) => opt.value === '');
        return emptyFound ? emptyFound.label : this.placeholder;
    },

    isDisabled() {
        return this.disabledState;
    },

    toggle() {
        this.syncFromDataset();

        if (this.isDisabled()) {
            return;
        }

        if (this.open) {
            this.open = false;
            return;
        }

        this.updatePosition();
        this.open = true;
    },

    close() {
        this.open = false;
    },

    updatePosition() {
        const trigger = this.$refs.trigger;
        if (!trigger) {
            return;
        }

        const rect = trigger.getBoundingClientRect();
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
        const spaceBelow = viewportHeight - rect.bottom;
        const estimatedHeight = Math.min(248, Math.max(120, this.flatOptions.length * 38 + 8));
        const openUpward = spaceBelow < estimatedHeight && rect.top > spaceBelow;
        const top = openUpward ? Math.max(8, rect.top - estimatedHeight - 4) : rect.bottom + 4;
        const width = Math.max(rect.width, 160);
        const maxLeft = Math.max(8, (window.innerWidth || document.documentElement.clientWidth) - width - 8);
        const left = Math.min(Math.max(8, rect.left), maxLeft);

        this.panelStyle = `top: ${Math.round(top)}px; left: ${Math.round(left)}px; width: ${Math.round(width)}px;`;
    },

    choose(val) {
        if (this.isDisabled()) {
            return;
        }

        const stringVal = String(val ?? '');
        this.selected = stringVal;
        // Close dropdown FIRST before any Livewire / form side effects to avoid orphaned body nodes
        this.open = false;

        this.$nextTick(() => {
            this.$root?.dispatchEvent(new CustomEvent('change', {
                detail: { value: stringVal },
                bubbles: true,
            }));

            if (this.wireAction && this.$wire && typeof this.$wire[this.wireAction] === 'function') {
                if (this.wireRecordId !== null && this.wireRecordId !== undefined) {
                    this.$wire[this.wireAction](this.wireRecordId, stringVal);
                } else {
                    this.$wire[this.wireAction](stringVal);
                }
                return;
            }

            if (this.wireModel && this.$wire) {
                this.$wire.set(this.wireModel, stringVal, this.wireLive);
                return;
            }

            if (this.autoSubmit) {
                const form = this.$root?.closest('form');
                if (form) {
                    form.submit();
                }
            }
        });
    },
});

window.bmwCopyDebugLog = async (triggerEl) => {
    const scope = triggerEl?.closest?.('[data-debug-log-scope]') || document;
    const payloadScript = scope.querySelector('[data-debug-log-payload]');
    if (!payloadScript) {
        return false;
    }

    let textToCopy = payloadScript.textContent || '';
    try {
        const parsed = JSON.parse(textToCopy);
        textToCopy = JSON.stringify(parsed, null, 2);
    } catch {
        // Keep raw payload text
    }

    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(textToCopy);
            return true;
        }
    } catch {
        // Fallback below
    }

    const temp = document.createElement('textarea');
    temp.value = textToCopy;
    temp.setAttribute('readonly', '');
    temp.style.position = 'fixed';
    temp.style.opacity = '0';
    document.body.appendChild(temp);
    temp.select();
    let ok = false;
    try {
        ok = document.execCommand('copy');
    } catch {
        ok = false;
    }
    document.body.removeChild(temp);
    return ok;
};

window.bmwSafeCrmPoll = ($wire, hasBlockingState) => {
    let timerId = null;

    const shouldSkipPoll = () => {
        if (document.visibilityState !== 'visible') {
            return true;
        }

        if (typeof hasBlockingState === 'function' && hasBlockingState()) {
            return true;
        }

        const active = document.activeElement;
        if (active && (
            active.tagName === 'INPUT'
            || active.tagName === 'TEXTAREA'
            || active.tagName === 'SELECT'
            || active.isContentEditable
        )) {
            return true;
        }

        const openDropdown = document.querySelector('[data-custom-select-panel]:not([style*="display: none"])');
        if (openDropdown && openDropdown.offsetParent !== null) {
            return true;
        }

        return false;
    };

    const start = () => {
        if (timerId) {
            clearInterval(timerId);
        }
        timerId = window.setInterval(() => {
            if (!$wire || shouldSkipPoll()) {
                return;
            }
            $wire.$refresh();
        }, 60000);
    };

    const stop = () => {
        if (timerId) {
            clearInterval(timerId);
            timerId = null;
        }
    };

    start();

    return {
        destroy: stop,
    };
};

window.bmwDashboardAutoRefresh = (intervalMs = 60000) => {
    if (window.__bmwDashboardAutoRefreshTimer) {
        clearInterval(window.__bmwDashboardAutoRefreshTimer);
    }

    window.__bmwDashboardAutoRefreshTimer = window.setInterval(async () => {
        if (document.visibilityState !== 'visible') {
            return;
        }

        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) {
            return;
        }

        if (document.querySelector('[role="dialog"]')) {
            return;
        }

        const currentContainer = document.querySelector('[data-dashboard-live-region]');
        if (!currentContainer) {
            return;
        }

        try {
            const response = await fetch(window.location.href, {
                headers: {
                    'X-Requested-With': 'XMLHttpRequest',
                    Accept: 'text/html',
                },
                credentials: 'same-origin',
            });
            if (!response.ok) {
                return;
            }
            const html = await response.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const freshContainer = doc.querySelector('[data-dashboard-live-region]');
            if (freshContainer && currentContainer.parentNode) {
                currentContainer.innerHTML = freshContainer.innerHTML;
            }
        } catch {
            // Silently ignore transient poll failure
        }
    }, intervalMs);
};

window.bmwFormatDots = (raw) => {
    const digits = String(raw ?? '').replace(/[^\d]/g, '');
    if (!digits) {
        return '';
    }
    return parseInt(digits, 10).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
};

window.bmwInstallmentCalculator = (rootEl) => {
    let parsed = {};
    if (typeof HTMLElement !== 'undefined' && rootEl instanceof HTMLElement) {
        const scriptEl = rootEl.querySelector('[data-installment-calc-config]');
        if (scriptEl) {
            try {
                parsed = JSON.parse(scriptEl.textContent || '{}');
            } catch {
                parsed = {};
            }
        }
    } else if (rootEl && typeof rootEl === 'object') {
        parsed = rootEl;
    }

    const cleanInt = (val, fallback = 0) => {
        if (val === null || val === undefined || val === '') {
            return fallback;
        }
        const digits = String(val).replace(/[^\d]/g, '');
        return digits ? parseInt(digits, 10) : fallback;
    };

    const formatDots = (num) => {
        if (num === null || num === undefined || num === '') {
            return '';
        }
        const n = Math.max(0, Math.round(Number(num) || 0));
        if (!Number.isFinite(n)) {
            return '';
        }
        return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    };

    const isEditMode = parsed.mode === 'edit';
    const hasInitialVehiclePrice = parsed.vehiclePrice !== null && parsed.vehiclePrice !== undefined && parsed.vehiclePrice !== '';
    const hasInitialDownPayment = parsed.downPayment !== null && parsed.downPayment !== undefined && parsed.downPayment !== '';

    const initVehiclePrice = hasInitialVehiclePrice ? cleanInt(parsed.vehiclePrice, 0) : null;
    const initDownPayment = hasInitialDownPayment ? cleanInt(parsed.downPayment, 0) : null;
    const initLoanAmount = cleanInt(parsed.loanAmount, 2000000000);
    const initMonthlyPayment = cleanInt(parsed.monthlyPayment, 42000000);
    const initPercent = (initVehiclePrice && initVehiclePrice > 0 && initDownPayment !== null)
        ? Math.round(((initDownPayment / initVehiclePrice) * 100) * 10) / 10
        : '';

    return {
        mode: isEditMode ? 'edit' : 'create',
        pricingEndpointTemplate: typeof parsed.pricingEndpointTemplate === 'string' ? parsed.pricingEndpointTemplate : '',
        productPrices: parsed.productPrices && typeof parsed.productPrices === 'object' ? parsed.productPrices : {},
        vehiclePrice: initVehiclePrice,
        vehiclePriceDisplay: initVehiclePrice !== null ? formatDots(initVehiclePrice) : '',
        downPayment: initDownPayment,
        downPaymentDisplay: initDownPayment !== null ? formatDots(initDownPayment) : '',
        downPaymentPercent: initPercent,
        loanAmount: initLoanAmount,
        loanAmountDisplay: formatDots(initLoanAmount),
        monthlyPayment: initMonthlyPayment,
        monthlyPaymentDisplay: formatDots(initMonthlyPayment),
        interestRate: parsed.interestRate !== undefined && parsed.interestRate !== null ? String(parsed.interestRate) : '7.9',
        fixedRateMonths: parsed.fixedRateMonths !== undefined && parsed.fixedRateMonths !== null ? cleanInt(parsed.fixedRateMonths, 12) : 12,
        floatingAdjustmentMonths: parsed.floatingAdjustmentMonths !== undefined && parsed.floatingAdjustmentMonths !== null
            ? String(parsed.floatingAdjustmentMonths)
            : '3',
        floatingInterestRate: parsed.floatingInterestRate !== undefined && parsed.floatingInterestRate !== null
            ? String(parsed.floatingInterestRate)
            : '',
        interestMethod: parsed.interestMethod === 'flat' ? 'flat' : 'reducing_balance',
        termMonths: Math.max(1, cleanInt(parsed.termMonths, 60)),
        paidInstallments: Math.max(0, cleanInt(parsed.paidInstallments, 0)),
        hasManualMonthlyOverride: isEditMode,
        pricingStatus: '',

        init() {
            // Do NOT overwrite monthlyPayment on mount for edit forms (preserves bank-rounded DB value)
            if (!isEditMode && parsed.hasOldMonthlyPayment !== true) {
                this.syncRecommendedMonthlyPayment();
            }
        },

        async onProductSelectChange(productId) {
            const idStr = String(productId ?? '').trim();
            if (!idStr) {
                this.pricingStatus = '';
                return;
            }

            if (this.pricingEndpointTemplate) {
                try {
                    const url = this.pricingEndpointTemplate.replace('__ID__', encodeURIComponent(idStr));
                    const response = await fetch(url, {
                        headers: {
                            Accept: 'application/json',
                            'X-Requested-With': 'XMLHttpRequest',
                        },
                        credentials: 'same-origin',
                    });
                    if (response.ok) {
                        const data = await response.json();
                        const price = cleanInt(data.price, 0);
                        if (price > 0) {
                            this.onVehiclePriceInput(String(price));
                            this.pricingStatus = `Đã lấy giá niêm yết ${data.name}: ${formatDots(price)} VNĐ`;
                            return;
                        }
                    }
                } catch {
                    // Fallback to preloaded productPrices map below
                }
            }

            if (Object.prototype.hasOwnProperty.call(this.productPrices, idStr)) {
                const cachedPrice = cleanInt(this.productPrices[idStr], 0);
                if (cachedPrice > 0) {
                    this.onVehiclePriceInput(String(cachedPrice));
                    this.pricingStatus = `Đã điền giá niêm yết: ${formatDots(cachedPrice)} VNĐ`;
                }
            }
        },

        formatCurrency(num) {
            return `${formatDots(Math.max(0, Math.round(Number(num) || 0)))} đ`;
        },

        onVehiclePriceInput(raw) {
            const digits = String(raw ?? '').replace(/[^\d]/g, '');
            if (digits === '') {
                this.vehiclePrice = null;
                this.vehiclePriceDisplay = '';
                return;
            }

            this.vehiclePrice = parseInt(digits, 10);
            this.vehiclePriceDisplay = formatDots(this.vehiclePrice);

            if (this.downPaymentPercent !== '' && Number(this.downPaymentPercent) >= 0) {
                const pct = Math.min(100, Math.max(0, Number(this.downPaymentPercent) || 0));
                this.downPayment = Math.round((this.vehiclePrice * pct) / 100);
                this.downPaymentDisplay = formatDots(this.downPayment);
            } else if (this.downPayment !== null && this.vehiclePrice > 0) {
                this.downPaymentPercent = Math.round(((this.downPayment / this.vehiclePrice) * 100) * 10) / 10;
            }

            if (this.downPayment !== null) {
                this.loanAmount = Math.max(0, this.vehiclePrice - this.downPayment);
                this.loanAmountDisplay = formatDots(this.loanAmount);
            }

            this.hasManualMonthlyOverride = false;
            this.syncRecommendedMonthlyPayment();
        },

        onDownPaymentInput(raw) {
            const digits = String(raw ?? '').replace(/[^\d]/g, '');
            if (digits === '') {
                this.downPayment = null;
                this.downPaymentDisplay = '';
                this.downPaymentPercent = '';
                return;
            }

            let dp = parseInt(digits, 10);
            if (this.vehiclePrice !== null && this.vehiclePrice > 0 && dp > this.vehiclePrice) {
                dp = this.vehiclePrice;
            }

            this.downPayment = dp;
            this.downPaymentDisplay = formatDots(dp);

            if (this.vehiclePrice !== null && this.vehiclePrice > 0) {
                this.downPaymentPercent = Math.round(((dp / this.vehiclePrice) * 100) * 10) / 10;
                this.loanAmount = Math.max(0, this.vehiclePrice - dp);
                this.loanAmountDisplay = formatDots(this.loanAmount);
            }

            this.hasManualMonthlyOverride = false;
            this.syncRecommendedMonthlyPayment();
        },

        onDownPaymentPercentInput(raw) {
            const cleaned = String(raw ?? '').replace(/[^0-9.]/g, '');
            if (cleaned === '') {
                this.downPaymentPercent = '';
                return;
            }

            const pct = Math.min(100, Math.max(0, parseFloat(cleaned) || 0));
            this.downPaymentPercent = pct;

            if (this.vehiclePrice !== null && this.vehiclePrice > 0) {
                this.downPayment = Math.round((this.vehiclePrice * pct) / 100);
                this.downPaymentDisplay = formatDots(this.downPayment);
                this.loanAmount = Math.max(0, this.vehiclePrice - this.downPayment);
                this.loanAmountDisplay = formatDots(this.loanAmount);
                this.hasManualMonthlyOverride = false;
                this.syncRecommendedMonthlyPayment();
            }
        },

        onLoanAmountInput(raw) {
            const digits = String(raw ?? '').replace(/[^\d]/g, '');
            const loan = digits === '' ? 0 : parseInt(digits, 10);
            this.loanAmount = loan;
            this.loanAmountDisplay = digits === '' ? '' : formatDots(loan);

            if (this.vehiclePrice !== null && this.vehiclePrice > 0 && loan <= this.vehiclePrice) {
                const derivedDp = Math.max(0, this.vehiclePrice - loan);
                this.downPayment = derivedDp;
                this.downPaymentDisplay = formatDots(derivedDp);
                this.downPaymentPercent = Math.round(((derivedDp / this.vehiclePrice) * 100) * 10) / 10;
            }

            this.hasManualMonthlyOverride = false;
            this.syncRecommendedMonthlyPayment();
        },

        onMonthlyPaymentInput(raw) {
            const digits = String(raw ?? '').replace(/[^\d]/g, '');
            const amount = digits === '' ? 0 : parseInt(digits, 10);
            this.monthlyPayment = amount;
            this.monthlyPaymentDisplay = digits === '' ? '' : formatDots(amount);
            this.hasManualMonthlyOverride = true;
        },

        onFormulaParamChange(newMethod = null, newAdjustmentMonths = null) {
            if (newMethod !== null) {
                this.interestMethod = newMethod === 'flat' ? 'flat' : 'reducing_balance';
            }
            if (newAdjustmentMonths !== null) {
                this.floatingAdjustmentMonths = String(newAdjustmentMonths);
            }
            const term = Math.max(1, parseInt(this.termMonths, 10) || 1);
            this.termMonths = Math.min(240, term);
            this.fixedRateMonths = Math.max(0, Math.min(this.termMonths, parseInt(this.fixedRateMonths, 10) || 0));
            if ((parseInt(this.paidInstallments, 10) || 0) > this.termMonths) {
                this.paidInstallments = this.termMonths;
            }
            this.hasManualMonthlyOverride = false;
            this.syncRecommendedMonthlyPayment();
        },

        syncRecommendedMonthlyPayment() {
            const calc = this.summary;
            if (calc.firstMonthTotal > 0) {
                this.monthlyPayment = calc.firstMonthTotal;
                this.monthlyPaymentDisplay = formatDots(calc.firstMonthTotal);
                this.hasManualMonthlyOverride = false;
            }
        },

        get summary() {
            const loan = Math.max(0, Number(this.loanAmount) || 0);
            const term = Math.max(1, Math.min(240, parseInt(this.termMonths, 10) || 1));
            const paid = Math.min(term, Math.max(0, parseInt(this.paidInstallments, 10) || 0));
            const annualRate = Math.max(0, parseFloat(this.interestRate) || 0);
            const fixedMonths = Math.max(0, Math.min(term, parseInt(this.fixedRateMonths, 10) || 0));
            const adjMonths = parseInt(this.floatingAdjustmentMonths, 10);
            const parsedFloating = this.floatingInterestRate !== '' && this.floatingInterestRate !== null
                ? parseFloat(this.floatingInterestRate)
                : NaN;
            const effectiveFloating = (!Number.isNaN(parsedFloating) && parsedFloating >= 0 && adjMonths > 0)
                ? parsedFloating
                : annualRate;
            const isFlat = this.interestMethod === 'flat';

            const basePrincipal = Math.floor(loan / term);
            let opening = loan;
            let totalInterest = 0;
            let paidPrincipal = 0;
            let firstMonthInterest = 0;
            let firstMonthTotal = 0;

            for (let period = 1; period <= term; period += 1) {
                const principal = period === term ? opening : basePrincipal;
                const isFixedPhase = fixedMonths === 0 ? false : period <= fixedMonths;
                const periodRate = isFixedPhase ? annualRate : effectiveFloating;
                const monthlyRate = (periodRate / 100) / 12;
                const interest = isFlat
                    ? Math.round(loan * monthlyRate)
                    : Math.round(opening * monthlyRate);
                const total = principal + interest;

                if (period === 1) {
                    firstMonthInterest = interest;
                    firstMonthTotal = total;
                }
                if (period <= paid) {
                    paidPrincipal += principal;
                }
                totalInterest += interest;
                opening = Math.max(0, opening - principal);
            }

            const avgMonthlyInterest = Math.round(totalInterest / term);
            const totalPayable = loan + totalInterest;
            const remainingPrincipal = Math.max(0, loan - paidPrincipal);

            return {
                monthlyPrincipal: basePrincipal,
                firstMonthInterest,
                firstMonthTotal,
                avgMonthlyInterest,
                totalInterest,
                totalPayable,
                remainingPrincipal,
                remainingMonths: Math.max(0, term - paid),
            };
        },
    };
};

Livewire.start();
