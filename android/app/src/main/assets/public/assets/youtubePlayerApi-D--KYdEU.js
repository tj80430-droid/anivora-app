// src/utils/youtubePlayerApi.ts
var ytApiPromise = null;
function extractYoutubeVideoId(rawUrl) {
	if (!rawUrl || typeof rawUrl !== "string") return null;
	const trimmed = rawUrl.trim();
	if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
	const match = trimmed.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|v\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
	return match && match[1] ? match[1] : null;
}
function loadYouTubeIframeApi() {
	if (typeof window === "undefined") return Promise.reject(/* @__PURE__ */ new Error("Window unavailable"));
	if (window.YT?.Player) return Promise.resolve(window.YT);
	if (ytApiPromise) return ytApiPromise;
	ytApiPromise = new Promise((resolve, reject) => {
		let settled = false;
		const finishResolve = (yt) => {
			if (settled) return;
			settled = true;
			resolve(yt);
		};
		const finishReject = (err) => {
			if (settled) return;
			settled = true;
			ytApiPromise = null;
			reject(err);
		};
		const existingReady = window.onYouTubeIframeAPIReady;
		window.onYouTubeIframeAPIReady = () => {
			if (typeof existingReady === "function") try {
				existingReady();
			} catch {}
			if (window.YT?.Player) finishResolve(window.YT);
		};
		if (!document.querySelector("script[src*=\"youtube.com/iframe_api\"]")) {
			const script = document.createElement("script");
			script.src = "https://www.youtube.com/iframe_api";
			script.async = true;
			script.onerror = () => finishReject(/* @__PURE__ */ new Error("Failed to load YouTube IFrame API"));
			document.head.appendChild(script);
		}
		const checkInterval = setInterval(() => {
			if (window.YT?.Player) {
				clearInterval(checkInterval);
				finishResolve(window.YT);
			}
		}, 100);
		setTimeout(() => {
			clearInterval(checkInterval);
			if (window.YT?.Player) finishResolve(window.YT);
			else finishReject(/* @__PURE__ */ new Error("YouTube IFrame API load timeout"));
		}, 9e3);
	});
	return ytApiPromise;
}
export { loadYouTubeIframeApi as n, extractYoutubeVideoId as t };
