export function PlaybackIcon({ playing }: { playing: boolean }) {
  return <span aria-hidden="true" className="playback-icon" data-playing={playing} />
}
