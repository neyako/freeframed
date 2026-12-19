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
      context?.drawImage(video, 0, 0, canvas.width, canvas.height);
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

  return <canvas ref={canvasRef} aria-hidden width={24} height={16} className="video-ambient" />;
}
