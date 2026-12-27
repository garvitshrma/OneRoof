import type { ComponentType } from 'react'
import { BlockBoundary } from './BlockBoundary'

// Wrap a block component so a crash stays inside the block
export function withBoundary<P extends object>(
  name: string,
  Block: ComponentType<P>
): (props: P) => React.JSX.Element {
  function Safe(props: P): React.JSX.Element {
    return (
      <BlockBoundary name={name}>
        <Block {...props} />
      </BlockBoundary>
    )
  }
  Safe.displayName = `Safe(${name})`
  return Safe
}
