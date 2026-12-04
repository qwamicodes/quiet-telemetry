import { CopyButton } from '@/components/copy-button'

/** A config snippet: file name, Copy (the real text), and the text as shown (token masked). */
export function CodeBlock({ file, shown, copy }: { file: string; shown: string; copy: string }) {
  return (
    // soft · key-value list & code block: a pale well at radius 11; the label and Copy sit inside it.
    <figure className="rounded-lg bg-code p-1.5">
      <figcaption className="flex h-control-sm items-center justify-between pr-0.5 pl-2.5 text-muted-foreground text-small">
        {file}
        <CopyButton text={copy} what="Config" />
      </figcaption>
      <pre className="overflow-x-auto px-2.5 pt-1.5 pb-2.5 font-mono text-small leading-5" data-testid="snippet">
        {shown}
      </pre>
    </figure>
  )
}
