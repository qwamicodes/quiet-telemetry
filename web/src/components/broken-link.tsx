import { Link } from '@tanstack/react-router'
import { UnlinkIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** A flow link whose id or line number can't be valid (hand-edited, truncated). */
export function BrokenLink() {
  return (
    <div className="flex flex-1 items-center justify-center rounded-2xl bg-surface p-6 my-3 mr-3">
      {/* soft · 08.13: a canvas card, the icon on a white tile. */}
      <div className="flex w-[440px] max-w-full flex-col items-center gap-3 rounded-2xl bg-canvas px-7 py-8 text-center">
        <span className="flex size-9 items-center justify-center rounded-xl bg-surface">
          <UnlinkIcon className="size-4 text-muted-foreground" />
        </span>
        <h1 className="font-semibold text-[15px] leading-5">This flow link is broken</h1>
        <p className="text-[13px] text-muted-foreground leading-[19px]">
          The id or line number in the address isn't one quiet could have made. Open the flow again from the stream or a
          search.
        </p>
        <Button size="sm" nativeButton={false} render={<Link to="/" />}>
          Back to the stream
        </Button>
      </div>
    </div>
  )
}
