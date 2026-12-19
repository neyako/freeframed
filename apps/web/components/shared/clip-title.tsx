export function ClipTitle({ name }: { name: string }) {
  const separator = name.lastIndexOf(' / ')
  if (separator <= 0 || separator + 3 >= name.length) return <>{name}</>

  return (
    <>
      <span className="sm:hidden">
        <span className="block truncate">{name.slice(separator + 3)}</span>
        <span className="block truncate text-xs font-normal text-text-secondary">{name.slice(0, separator)}</span>
      </span>
      <span className="hidden sm:inline">{name}</span>
    </>
  )
}
