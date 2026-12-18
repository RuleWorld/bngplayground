// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import {
  encodeModelForUrl,
  decodeModelFromUrl,
  getModelFromUrl,
  getSharedModelFromUrl,
  generateShareUrl,
  clearModelFromUrl,
} from '../src/utils/shareUrl';

describe('shareUrl utils', () => {
  it('decodes a raw base64 model from hash', () => {
    const code = 'A+B\nparam k=1';
    const encoded = encodeModelForUrl(code);
    window.location.hash = `#model=${encoded}`;
    expect(getModelFromUrl()).toBe(code);
  });

  it('decodes a percent-encoded model from hash', () => {
    const code = 'A+B\nparam k=1';
    const encoded = encodeModelForUrl(code);
    // Simulate a link that was percent-encoded (e.g. sent via email)
    window.location.hash = `#model=${encodeURIComponent(encoded)}`;
    expect(getModelFromUrl()).toBe(code);
  });

  it('finds model when there are other hash params', () => {
    const code = 'species A+B -> C';
    const encoded = encodeModelForUrl(code);
    window.location.hash = `#foo=1&model=${encoded}&bar=2`;
    expect(getModelFromUrl()).toBe(code);
  });

  it('returns null when no model is present', () => {
    window.location.hash = '#foo=bar';
    expect(getModelFromUrl()).toBeNull();
  });

  it('parses optional name and modelId metadata', () => {
    const code = 'begin model\nend model';
    const encoded = encodeModelForUrl(code);
    window.location.hash = `#model=${encoded}&name=${encodeURIComponent('My Model')}&modelId=abc123`;

    const shared = getSharedModelFromUrl();
    expect(shared?.code).toBe(code);
    expect(shared?.name).toBe('My Model');
    expect(shared?.modelId).toBe('abc123');
  });
});

describe('generateShareUrl', () => {
  it('generates a URL with only the model code', () => {
    const code = 'A+B';
    const encoded = encodeModelForUrl(code);
    const urlString = generateShareUrl(code);
    const url = new URL(urlString);
    expect(url.hash).toBe(`#model=${encodeURIComponent(encoded)}`);
  });

  it('generates a URL with model code and name', () => {
    const code = 'A+B';
    const encoded = encodeModelForUrl(code);
    const urlString = generateShareUrl(code, { name: 'My Model' });
    const url = new URL(urlString);
    expect(url.hash).toBe(`#model=${encodeURIComponent(encoded)}&name=My%20Model`);
  });

  it('generates a URL with model code, name, and modelId', () => {
    const code = 'A+B';
    const encoded = encodeModelForUrl(code);
    const urlString = generateShareUrl(code, { name: 'My Model', modelId: 'abc123' });
    const url = new URL(urlString);
    expect(url.hash).toBe(`#model=${encodeURIComponent(encoded)}&name=My%20Model&modelId=abc123`);
  });

  it('compresses realistic BNGL models to significantly shorter URL-safe share links', () => {
    const bngl = `# EGFR-like receptor-ligand binding model (μM, s^-1)
begin model
begin parameters
  kf 0.15
  kr 0.05
  kp 0.2
  kd 0.08
  L0 100
  R0 80
end parameters
begin molecule types
  L(r)
  R(l,y~u~p)
end molecule types
begin seed species
  L(r) L0
  R(l,y~u) R0
end seed species
begin observables
  Molecules FreeL L(r)
  Molecules BoundR R(l!+)
  Molecules PhosR R(y~p)
end observables
begin reaction rules
  Bind: L(r) + R(l) <-> L(r!1).R(l!1) kf, kr
  Phos: R(l!+,y~u) -> R(l!+,y~p) kp
  Dephos: R(y~p) -> R(y~u) kd
end reaction rules
end model
`;
    const encoded = encodeModelForUrl(bngl);
    expect(encoded.startsWith('z.')).toBe(true);
    // Uses only unreserved URL characters so encodeURIComponent adds zero overhead
    expect(encodeURIComponent(encoded)).toBe(encoded);

    // Compare against legacy uncompressed base64 + encodeURIComponent
    const legacyBase64 = btoa(
      Array.from(new TextEncoder().encode(bngl), (b) => String.fromCodePoint(b)).join('')
    );
    const legacyParamLen = encodeURIComponent(legacyBase64).length;
    expect(encoded.length).toBeLessThan(legacyParamLen * 0.55);

    // Round-trip via decodeModelFromUrl and generateShareUrl / getSharedModelFromUrl
    expect(decodeModelFromUrl(encoded)).toBe(bngl);
    const shareUrl = generateShareUrl(bngl, { name: 'EGFR' });
    window.location.hash = new URL(shareUrl).hash;
    expect(getSharedModelFromUrl()?.code).toBe(bngl);
    expect(getSharedModelFromUrl()?.name).toBe('EGFR');

    // Backward compatibility: legacy uncompressed base64 links still decode cleanly
    window.location.hash = `#model=${encodeURIComponent(legacyBase64)}`;
    expect(getSharedModelFromUrl()?.code).toBe(bngl);
  });
});

describe('clearModelFromUrl', () => {
  it('preserves hash across repeated reads until explicitly cleared', () => {
    const code = 'begin model\nbegin parameters\n  kf 0.15\nend parameters\nend model';
    const encoded = encodeModelForUrl(code);
    window.location.hash = `#model=${encodeURIComponent(encoded)}&name=SharedTest`;

    // Reading the shared model must not strip the hash (so browser reload restores the same model)
    expect(getSharedModelFromUrl()?.code).toBe(code);
    expect(window.location.hash).toContain('model=');
    expect(getSharedModelFromUrl()?.code).toBe(code);

    // Explicitly clearing removes the model hash when switching to another model
    clearModelFromUrl();
    expect(window.location.hash).toBe('');
    expect(getSharedModelFromUrl()).toBeNull();
  });
});
