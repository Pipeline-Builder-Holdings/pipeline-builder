// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';

const mockExecSync = jest.fn<AnyFn>();

jest.unstable_mockModule('child_process', () => ({
  __esModule: true,
  execSync: mockExecSync,
  spawn: jest.fn<AnyFn>(),
  default: { execSync: mockExecSync, spawn: jest.fn<AnyFn>() },
}));

const {
  checkCdkAvailable,
  ensureCdkAvailable,
  executeCdkShellCommand,
  getCdkInfo,
  boilerplateAppArg,
} = await import('../src/utils/cdk-utils.js');

describe('getCdkInfo', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('should return available and version when cdk --version succeeds', () => {
    mockExecSync.mockReturnValue('2.240.0' as any);
    const info = getCdkInfo();
    expect(info.available).toBe(true);
    expect(info.version).toBe('2.240.0');
    expect(mockExecSync).toHaveBeenCalledWith('cdk --version', { encoding: 'utf-8', stdio: 'pipe' });
  });

  it('should return unavailable with error when cdk --version throws', () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('command not found');
    });
    const info = getCdkInfo();
    expect(info.available).toBe(false);
    expect(info.version).toBeNull();
    expect(info.error).toBe('command not found');
  });
});

describe('checkCdkAvailable', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('should return true when cdk is available', () => {
    mockExecSync.mockReturnValue('2.240.0' as any);
    expect(checkCdkAvailable()).toBe(true);
  });

  it('should return false when cdk is not available', () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('command not found');
    });
    expect(checkCdkAvailable()).toBe(false);
  });
});

describe('ensureCdkAvailable', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('should return void when cdk is available', () => {
    mockExecSync.mockReturnValue('2.240.0' as any);
    expect(() => ensureCdkAvailable()).not.toThrow();
  });

  it('should throw when cdk is not available', () => {
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    mockExecSync.mockImplementation(() => {
      throw new Error('command not found');
    });
    expect(() => ensureCdkAvailable()).toThrow('AWS CDK not found');
    consoleSpy.mockRestore();
  });

  it('should print install hint when cdk is missing', () => {
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    mockExecSync.mockImplementation(() => {
      throw new Error('command not found');
    });
    try { ensureCdkAvailable(); } catch { /* expected */ }
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('npm install -g aws-cdk'),
    );
    consoleSpy.mockRestore();
  });
});

describe('boilerplateAppArg', () => {
  it('runs dist/boilerplate.js, the sibling of the caller directory', () => {
    expect(boilerplateAppArg('/abs/pm/dist/commands')).toBe("--app='node '\\''/abs/pm/dist/boilerplate.js'\\'''");
  });

  // cdk runs the --app value through a shell, so the install path must be quoted
  // INSIDE the (itself shell-quoted) app string — a home dir with a space or a
  // quote otherwise splits `node <path>` into the wrong argv.
  it('quotes the boilerplate path inside a shell-quoted app command', () => {
    expect(boilerplateAppArg("/Users/A B/it's/dist/commands"))
      .toBe('--app=\'node \'\\\'\'/Users/A B/it\'\\\'\'\\\'\\\'\'\'\\\'\'s/dist/boilerplate.js\'\\\'\'\'');
  });
});

describe('executeCdkShellCommand', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('should execute command with inherited stdio by default', () => {
    mockExecSync.mockReturnValue(Buffer.from(''));
    const result = executeCdkShellCommand('cdk bootstrap aws://123/us-east-1');

    expect(typeof result.duration).toBe('number');
    expect(mockExecSync).toHaveBeenCalledWith(
      'cdk bootstrap aws://123/us-east-1',
      expect.objectContaining({ stdio: 'inherit' }),
    );
  });

  it('should use pipe stdio when showOutput is false', () => {
    mockExecSync.mockReturnValue(Buffer.from(''));
    executeCdkShellCommand('cdk synth', { showOutput: false });

    expect(mockExecSync).toHaveBeenCalledWith(
      'cdk synth',
      expect.objectContaining({ stdio: 'pipe' }),
    );
  });

  it('should merge extra env vars into process.env', () => {
    mockExecSync.mockReturnValue(Buffer.from(''));
    executeCdkShellCommand('cdk deploy', { env: { PIPELINE_PROPS_FILE: '/tmp/props.json' } });

    const callArgs = mockExecSync.mock.calls[0]![1] as { env: Record<string, string> };
    expect(callArgs.env.PIPELINE_PROPS_FILE).toBe('/tmp/props.json');
  });

  it('should return duration in milliseconds', () => {
    mockExecSync.mockReturnValue(Buffer.from(''));
    const result = executeCdkShellCommand('cdk bootstrap aws://123/us-east-1');

    expect(result.duration).toBeGreaterThanOrEqual(0);
  });

  it('should throw on execution failure', () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('CDK failed');
    });

    expect(() => executeCdkShellCommand('cdk deploy')).toThrow('CDK failed');
  });

  it('should log error to stderr when debug is true and command fails', () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockExecSync.mockImplementation(() => {
      throw new Error('CDK failed');
    });

    expect(() => executeCdkShellCommand('cdk deploy', { debug: true })).toThrow('CDK failed');
    expect(consoleSpy).toHaveBeenCalledWith('CDK execution failed:', expect.any(Error));
    consoleSpy.mockRestore();
  });

  it('should not log error when debug is false and command fails', () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockExecSync.mockImplementation(() => {
      throw new Error('CDK failed');
    });

    expect(() => executeCdkShellCommand('cdk deploy', { debug: false })).toThrow('CDK failed');
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});
