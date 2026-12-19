import { useCallback, useEffect, useRef, useState } from "react";
import type { UseVideoPlayerReturn } from "@/hooks/use-video-player";

type Source = "pointer" | "space";

export function usePlaybackHold({ videoRef, play, pause, setPlaybackRate }: UseVideoPlayerReturn) {
  const source = useRef<Source | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previous = useRef({ rate: 1, paused: false });
  const [active, setActive] = useState(false);

  const start = useCallback((input: Source) => {
    if (source.current) return;
    source.current = input;
    timer.current = setTimeout(() => {
      const video = videoRef.current;
      if (!video) return;
      timer.current = null;
      previous.current = { rate: video.playbackRate, paused: video.paused };
      setPlaybackRate(2);
      if (video.paused) play();
      setActive(true);
    }, 500);
  }, [play, setPlaybackRate, videoRef]);

  const finish = useCallback((input: Source) => {
    if (source.current !== input) return;
    source.current = null;
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
      return "tap";
    }
    setPlaybackRate(previous.current.rate);
    if (previous.current.paused) pause();
    setActive(false);
    return "hold";
  }, [pause, setPlaybackRate]);

  useEffect(() => {
    const cancel = () => {
      if (source.current) finish(source.current);
    };
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [finish]);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!active || !video) return;
    const enforce = () => {
      if (source.current && video.playbackRate !== 2) video.playbackRate = 2;
    };
    video.addEventListener("ratechange", enforce);
    return () => video.removeEventListener("ratechange", enforce);
  }, [active, videoRef]);

  return { active, start, finish };
}
