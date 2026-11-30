import type { ReactNode } from "react";
import { useId } from "react";
import { ArgTypes, Canvas, Controls, Title, useOf } from "@storybook/addon-docs/blocks";

/** One part of the page: a region named by its heading. */
function Part({ name, children }: { name: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{name}</h2>
      {children}
    </section>
  );
}

/**
 * The Docs page of a story file, the one page its sidebar entry opens: the gallery (the `AllStates`
 * story), the `Playground` story with its Controls, then the props table of the `Playground`'s
 * args. It reads the two stories from the file by those export names.
 */
export function ComponentPage() {
  const { csfFile } = useOf("meta", ["meta"]);
  const { AllStates, Playground } = csfFile.moduleExports;
  return (
    <>
      <Title />
      <Part name="Gallery">
        <Canvas of={AllStates} />
      </Part>
      <Part name="Playground">
        <Canvas of={Playground} />
        <Controls of={Playground} />
      </Part>
      <Part name="Props">
        <ArgTypes of={Playground} />
      </Part>
    </>
  );
}
