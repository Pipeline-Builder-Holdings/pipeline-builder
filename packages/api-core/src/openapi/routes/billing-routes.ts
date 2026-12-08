// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { registry } from '../registry.js';

const tags = ['Billing'];
const auth = [{ bearerAuth: [] }];

export function registerBillingRoutes(): void {
  registry.registerPath({
    method: 'get',
    path: '/billing/plans',
    summary: 'List active plans',
    description: 'List all active billing plans. No authentication required.',
    tags,
    responses: { 200: { description: 'List of active billing plans' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/billing/plans/{planId}',
    summary: 'Get plan by ID',
    tags,
    responses: { 200: { description: 'Plan details' }, 404: { description: 'Plan not found' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/billing/subscriptions',
    summary: 'Create subscription',
    description: 'Create a new billing subscription for the current organization.',
    tags,
    security: auth,
    responses: { 201: { description: 'Subscription created' }, 400: { description: 'Validation error' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/billing/subscriptions',
    summary: 'List subscriptions',
    description: 'List billing subscriptions for the current organization.',
    tags,
    security: auth,
    responses: { 200: { description: 'List of subscriptions' } },
  });

  registry.registerPath({
    method: 'put',
    path: '/billing/subscriptions/{id}',
    summary: 'Update subscription',
    tags,
    security: auth,
    responses: { 200: { description: 'Subscription updated' }, 404: { description: 'Not found' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/billing/subscriptions/{id}/cancel',
    summary: 'Cancel subscription',
    description: 'Cancel the subscription at the end of the current period. Requires `billing:manage`, the root org, '
      + 'and a step-up token. Refused for a subscription AWS Marketplace manages.',
    tags,
    security: auth,
    responses: {
      200: { description: 'Subscription set to cancel at period end' },
      401: { description: 'STEP_UP_REQUIRED — no step-up token' },
      404: { description: 'Not found' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/billing/marketplace/resolve',
    summary: 'Resolve an AWS Marketplace registration',
    description: 'The AWS Marketplace registration redirect: exchanges the registration token (in the body, never the '
      + 'query) for a pending registration. Unauthenticated.',
    tags,
    responses: { 200: { description: 'Pending registration' }, 201: { description: 'Registration resolved' }, 400: { description: 'Missing or invalid token' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/billing/marketplace/claim',
    summary: 'Claim an AWS Marketplace registration',
    description: 'Bind a resolved Marketplace registration to the caller\'s organization. Requires `billing:manage`.',
    tags,
    security: auth,
    responses: {
      201: { description: 'Registration bound to the organization' },
      400: { description: 'registrationRef is required' },
      409: { description: 'The license or the organization is already bound' },
      410: { description: 'Registration link expired or already used' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/billing/marketplace/sns',
    summary: 'AWS Marketplace license events',
    description: 'Webhook for AWS Marketplace license events (EventBridge via SNS). Authenticated by the SNS message '
      + 'signature, not a bearer token.',
    tags,
    responses: {
      200: { description: 'Event processed (or a duplicate acknowledged)' },
      400: { description: 'Invalid SNS message format' },
      403: { description: 'Invalid signature, unexpected topic, or a timestamp outside the window' },
      503: { description: 'The same message is still being processed; SNS retries' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/billing/marketplace/entitlements',
    summary: 'Current AWS Marketplace entitlements',
    description: 'The organization\'s current Marketplace entitlements. Requires `billing:read`.',
    tags,
    security: auth,
    responses: { 200: { description: 'Entitlements' } },
  });
}
