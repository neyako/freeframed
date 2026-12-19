import { Avatar } from '@/components/shared/avatar'
import { formatAgo } from '@/lib/utils'

interface ThreadAuthorProps {
  name: string
  src?: string | null
  own: boolean
  createdAt: string
}

function hueOf(key: string) {
  let h = 7
  for (const c of key) h = (h * 31 + c.codePointAt(0)!) >>> 0
  const hues = [356, 12, 40, 22, 330, 348, 30, 4]
  return hues[h % hues.length]
}

export function ThreadAuthor({ name, src, own, createdAt }: ThreadAuthorProps) {
  return (
    <>
      <span className="ui-ctc__avatar" style={{ color: `hsl(${hueOf(name)} 72% 64%)` }}>
        <Avatar name={name} src={src} size="sm" />
      </span>
      <span className="ui-ctc__name" dir="auto" title={name}>{own ? 'You' : name}</span>
      <time className="ui-ctc__time" dateTime={createdAt}>{formatAgo(createdAt)}</time>
    </>
  )
}
