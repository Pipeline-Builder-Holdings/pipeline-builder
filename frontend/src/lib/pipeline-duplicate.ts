// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { BuilderProps } from '@/types';

/**
 * A pipeline's props as the start of a new one (Duplicate): a deep copy with
 * the identity cleared — `project` and `pipelineName` (a new pipeline is a new
 * slot) and the synth source (a new pipeline almost always builds a different
 * repository; the wizard asks for it again). The organization stays: it is the
 * org's, not the pipeline's. Everything else — stages, plugins, settings — is kept.
 */
export function duplicateProps(props: BuilderProps): BuilderProps {
  const copy = JSON.parse(JSON.stringify(props)) as BuilderProps; // props are plain JSON
  copy.project = '';
  delete copy.pipelineName;
  if (copy.synth && typeof copy.synth === 'object') {
    const { source: _source, ...synth } = copy.synth as Record<string, unknown>;
    copy.synth = synth;
  }
  return copy;
}
