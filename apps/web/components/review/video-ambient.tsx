import { useEffect, useRef, type RefObject } from "react";

export function VideoAmbient({ videoRef }: { videoRef: RefObject<HTMLVideoElement> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let lastSample = -Infinity;

    const sample = () => {
      if (document.hidden || reduced?.matches || video.readyState < 2) return;
      const context = canvas.getContext("2d");
      if (!context) return;
      if (typeof context.filter === "string") {
        canvas.dataset.filtered = "";
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.filter = "blur(5px) saturate(1.35)";
        context.drawImage(video, 24, 16, 96, 64);
      } else {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
      }
      lastSample = performance.now();
    };

    function onTimeUpdate() {
      if (performance.now() - lastSample >= 1000) sample();
    }

    sample();
    video.addEventListener("loadeddata", sample);
    video.addEventListener("seeked", sample);
    video.addEventListener("timeupdate", onTimeUpdate);
    document.addEventListener("visibilitychange", sample);
    return () => {
      video.removeEventListener("loadeddata", sample);
      video.removeEventListener("seeked", sample);
      video.removeEventListener("timeupdate", onTimeUpdate);
      document.removeEventListener("visibilitychange", sample);
    };
  }, [videoRef]);

  return <canvas ref={canvasRef} aria-hidden width={144} height={96} className="video-ambient" />;
}
