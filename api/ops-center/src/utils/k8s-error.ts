// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** A non-2xx answer from the Kubernetes API server, carrying its status (see utils/k8s-client.ts). */
export class K8sHttpError extends Error {
  constructor(readonly status: number, method: string, path: string, body: string) {
    super(`k8s ${method} ${path} -> ${status} ${body.slice(0, 300)}`);
    this.name = 'K8sHttpError';
  }
}

/** True when `err` is the API server saying the object does not exist. */
export function isK8sNotFound(err: unknown): boolean {
  return err instanceof K8sHttpError && err.status === 404;
}
