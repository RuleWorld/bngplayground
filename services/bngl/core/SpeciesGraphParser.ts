import { Component } from './Component';
import { Molecule } from './Molecule';
import { SpeciesGraph } from './SpeciesGraph';

export function splitMolecules(str: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    if (char === 40) depth++;
    else if (char === 41) depth--;
    else if (char === 46 && depth === 0) {
      parts.push(str.substring(start, i));
      start = i + 1;
    }
  }
  parts.push(str.substring(start));
  return parts;
}

export function parseComponent(compStr: string): Component {
  const parts = compStr.split('!');
  const nameAndStates = parts[0].trim();
  const bondParts = parts.slice(1);
  const stateParts = nameAndStates.split('~');
  const name = stateParts[0];
  const states = stateParts.slice(1);
  const component = new Component(name, states);
  if (states.length > 0) component.state = states[0];
  if (component.state === '*' || component.state === '?') {
    component.state = '?';
  }

  for (const bondPart of bondParts) {
    if (bondPart === '?__SYN__') {
      component.wildcard = '?';
      component.syntheticWildcard = true;
    } else if (bondPart === '+' || bondPart === '?' || bondPart === '-') {
      component.wildcard = bondPart;
    } else if (bondPart === '.') {
      component.wildcard = '-';
    } else {
      const bond = parseInt(bondPart, 10);
      if (!isNaN(bond) && bond >= 0) {
        component.edges.set(bond, -1);
      }
    }
  }
  return component;
}

export function parseMolecule(molStr: string): Molecule {
  let compartment: string | undefined;
  let cleanStr = molStr.trim();

  if (cleanStr.startsWith('$')) {
    cleanStr = cleanStr.slice(1).trim();
  }

  const prefixMatch = cleanStr.match(/^@([A-Za-z0-9_]+)::?(.+)$/);
  if (prefixMatch) {
    compartment = prefixMatch[1];
    cleanStr = prefixMatch[2].trim();
    if (cleanStr.startsWith('$')) {
      cleanStr = cleanStr.slice(1).trim();
    }
  }

  let label: string | undefined;
  let baseStr = cleanStr;
  let depth = 0;
  for (let i = 0; i < cleanStr.length; i++) {
    const char = cleanStr[i];
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === '%' && depth === 0) {
      baseStr = cleanStr.slice(0, i).trim();
      label = cleanStr.slice(i + 1).trim();
      break;
    }
  }

  const parseMoleculeFields = (
    input: string,
  ): { name: string; componentStr: string; moleculeWildcard?: string; suffixCompartment?: string } | null => {
    const str = input.trim();
    if (!str) return null;

    let idx = 0;
    const first = str[idx];
    if (!first) return null;

    if (first === '*') {
      idx = 1;
    } else {
      if (!/[A-Za-z_]/.test(first)) return null;
      idx++;
      while (idx < str.length && /[A-Za-z0-9_]/.test(str[idx])) idx++;
    }
    const name = str.slice(0, idx);

    while (idx < str.length && /\s/.test(str[idx])) idx++;

    let componentStr = '';
    if (idx < str.length && str[idx] === '(') {
      const closeIdx = str.indexOf(')', idx + 1);
      if (closeIdx < 0) return null;
      componentStr = str.slice(idx + 1, closeIdx);
      idx = closeIdx + 1;
      while (idx < str.length && /\s/.test(str[idx])) idx++;
    }

    let moleculeWildcard: string | undefined;
    if (idx + 1 < str.length && str[idx] === '!' && (str[idx + 1] === '+' || str[idx + 1] === '?')) {
      moleculeWildcard = str[idx + 1];
      idx += 2;
      while (idx < str.length && /\s/.test(str[idx])) idx++;
    }

    let suffixCompartment: string | undefined;
    if (idx < str.length && str[idx] === '@') {
      const comp = str.slice(idx + 1).trim();
      if (!/^[A-Za-z0-9_]+$/.test(comp)) return null;
      suffixCompartment = comp;
      idx = str.length;
    }

    while (idx < str.length && /\s/.test(str[idx])) idx++;
    if (idx !== str.length) return null;

    return { name, componentStr, moleculeWildcard, suffixCompartment };
  };

  const parsedFields = parseMoleculeFields(baseStr);
  if (!parsedFields) {
    if (baseStr.trim() === '*') {
      const molecule = new Molecule('*', [], compartment);
      if (label) molecule.label = label;
      return molecule;
    }
    const trimmedBase = baseStr.trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedBase)) {
      const molecule = new Molecule(baseStr, [], compartment);
      if (label) molecule.label = label;
      return molecule;
    }
    throw new Error(
      `Invalid molecule name: "${baseStr}". ` +
        'Molecule names must start with a letter or underscore, followed by letters, digits, or underscores. ' +
        'Examples of valid names: A, EGF_receptor, _temp1.',
    );
  }

  const { name, componentStr, moleculeWildcard, suffixCompartment } = parsedFields;
  if (suffixCompartment) {
    compartment = suffixCompartment;
  }

  if (!componentStr || !componentStr.trim()) {
    const molecule = new Molecule(name, [], compartment);
    if (label) molecule.label = label;
    if (moleculeWildcard) molecule.wildcard = moleculeWildcard;
    return molecule;
  }

  const components: Component[] = [];
  for (const compStr of componentStr.split(',')) {
    const trimmed = compStr.trim();
    if (!trimmed) continue;
    components.push(parseComponent(trimmed));
  }

  const molecule = new Molecule(name, components, compartment);
  if (label) molecule.label = label;
  if (moleculeWildcard) molecule.wildcard = moleculeWildcard;
  return molecule;
}

export function parseSpeciesGraph(bnglString: string, resolveBonds: boolean = true): SpeciesGraph {
  const graph = new SpeciesGraph();
  if (!bnglString.trim()) return graph;

  let globalCompartment: string | undefined;
  let content = bnglString.trim();

  if (content.startsWith('$')) {
    content = content.slice(1).trim();
  }

  const prefixMatch = content.match(/^@([A-Za-z0-9_]+):(:?)(.+)$/);
  if (prefixMatch) {
    globalCompartment = prefixMatch[1];
    content = prefixMatch[3].trim();
    if (content.startsWith('$')) {
      content = content.slice(1).trim();
    }
    graph.compartment = globalCompartment;
  }

  if (!globalCompartment) {
    const suffixMatch = content.match(/^(.+\))@([A-Za-z0-9_]+)$/);
    if (suffixMatch) {
      globalCompartment = suffixMatch[2];
      content = suffixMatch[1];
      graph.compartment = globalCompartment;
    }
  }

  if (!globalCompartment) {
    const bareSuffixMatch = content.match(/^([A-Za-z_][A-Za-z0-9_]*)@([A-Za-z0-9_]+)$/);
    if (bareSuffixMatch) {
      globalCompartment = bareSuffixMatch[2];
      content = `${bareSuffixMatch[1]}()`;
      graph.compartment = globalCompartment;
    }
  }

  const moleculeStrings = splitMolecules(content);
  for (const molStr of moleculeStrings) {
    const molecule = parseMolecule(molStr.trim());
    const molMatch = molStr.trim().match(/^(.+?)@([A-Za-z0-9_]+)$/);
    if (molMatch) {
      molecule.compartment = molMatch[2];
    } else if (globalCompartment) {
      molecule.compartment = globalCompartment;
    }
    graph.molecules.push(molecule);
  }

  if (resolveBonds) {
    const bondMap = new Map<number, { molIdx: number; compIdx: number }[]>();
    graph.molecules.forEach((mol, molIdx) => {
      mol.components.forEach((comp, compIdx) => {
        for (const bond of comp.edges.keys()) {
          if (!bondMap.has(bond)) bondMap.set(bond, []);
          bondMap.get(bond)!.push({ molIdx, compIdx });
        }
      });
    });

    bondMap.forEach((partners, label) => {
      if (partners.length === 2) {
        const [p1, p2] = partners;
        graph.addBond(p1.molIdx, p1.compIdx, p2.molIdx, p2.compIdx, label);
      }
    });
  }

  return graph;
}

export function validatePattern(bnglString: string): string | null {
  const trimmed = bnglString.trim();
  if (!trimmed) return 'Observable pattern cannot be empty';

  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '(') depth++;
    else if (trimmed[i] === ')') {
      depth--;
      if (depth < 0) return `Unmatched closing parenthesis at position ${i + 1}`;
    }
  }
  if (depth > 0) return 'Unmatched opening parenthesis in pattern';

  let content = trimmed;
  if (content.startsWith('$')) {
    content = content.slice(1).trim();
  }
  const prefixMatch = content.match(/^@([A-Za-z_][A-Za-z0-9_]*):(:?)(.+)$/);
  if (prefixMatch) {
    if (!/^[A-Za-z_]/.test(prefixMatch[1])) {
      return `Invalid compartment name "${prefixMatch[1]}": must start with a letter or underscore`;
    }
    content = prefixMatch[3].trim();
    if (content.startsWith('$')) {
      content = content.slice(1).trim();
    }
  }

  const suffixMatch = content.match(/^(.+\))@([A-Za-z_][A-Za-z0-9_]+)$/);
  if (suffixMatch) {
    if (!/^[A-Za-z_]/.test(suffixMatch[2])) {
      return `Invalid compartment name "${suffixMatch[2]}": must start with a letter or underscore`;
    }
    content = suffixMatch[1];
  }

  const bareSuffixMatch = content.match(/^([A-Za-z_][A-Za-z0-9_]*)@([A-Za-z_][A-Za-z0-9_]+)$/);
  if (bareSuffixMatch) {
    if (!/^[A-Za-z_]/.test(bareSuffixMatch[2])) {
      return `Invalid compartment name "${bareSuffixMatch[2]}": must start with a letter or underscore`;
    }
    content = `${bareSuffixMatch[1]}()`;
  }

  const moleculeStrings = splitMolecules(content);
  for (const molStr of moleculeStrings) {
    const trimmedMol = molStr.trim();
    if (!trimmedMol) return 'Empty molecule name in pattern';

    if (trimmedMol.includes('@')) {
      const validCompartmentMatch = trimmedMol.match(/^([A-Za-z_][A-Za-z0-9_]*)(\([^)]*\))?@([A-Za-z_][A-Za-z0-9_]+)$/);
      if (!validCompartmentMatch) {
        const atMatch = trimmedMol.match(/@([A-Za-z0-9_]+)/);
        if (atMatch) {
          return `Invalid compartment name "${atMatch[1]}": must start with a letter or underscore`;
        }
        return 'Invalid pattern: contains unhandled "@" notation';
      }
    }

    if (trimmedMol.includes(')!') && !trimmedMol.includes(')!+') && !trimmedMol.includes(')!?')) {
      return `Molecule-level specific bonds like "${trimmedMol}" are not supported. Use molecule-level wildcards (!+, !?) instead.`;
    }

    const nameMatch = trimmedMol.match(/^([A-Za-z_][A-Za-z0-9_]*|\*)/);
    if (!nameMatch || /^\d/.test(trimmedMol) || /^\d/.test(trimmedMol.replace(/^\*/, ''))) {
      return `Invalid molecule name "${trimmedMol}": must start with a letter, underscore, or wildcard (*)`;
    }

    if (/^\d+$/.test(trimmedMol) || /^\d+(@[A-Za-z_][A-Za-z0-9_]*)?$/.test(trimmedMol)) {
      return `Invalid molecule name "${trimmedMol}": name cannot consist only of numbers`;
    }

    const validChars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_~!?,()+%@-[ ]*';
    for (let i = 0; i < trimmedMol.length; i++) {
      if (!validChars.includes(trimmedMol[i])) {
        return `Invalid character "${trimmedMol[i]}" in molecule "${trimmedMol}"`;
      }
    }

    const componentMatch = trimmedMol.match(/\(([^)]*)\)/);
    if (componentMatch) {
      const bondMatches = componentMatch[1].matchAll(/!([^!,\s)]+)/g);
      for (const bondMatch of bondMatches) {
        const bondLabel = bondMatch[1];
        if (bondLabel === '+' || bondLabel === '?' || bondLabel === '-') continue;
        const bondNum = parseInt(bondLabel, 10);
        if (isNaN(bondNum) || bondNum <= 0) {
          return `Invalid bond label "${bondLabel}" in molecule "${trimmedMol}": must be a positive integer`;
        }
      }
    }
  }

  return null;
}
