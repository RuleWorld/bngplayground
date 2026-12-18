import { describe, expect, it } from 'vitest';
import {
  formatPublishedModelDescription,
  formatPublishedModelLabel,
  isPublishedModelPath,
  repairMojibake,
} from '../src/utils/publishedModelLabels';

describe('publishedModelLabels', () => {
  it('repairs triple- and double-encoded UTF-8 mojibake', () => {
    expect(repairMojibake('FcÃƒÅ½Ã‚ÂµRI signaling')).toBe('FcεRI signaling');
    expect(repairMojibake('FcÎµRI')).toBe('FcεRI');
  });

  it('formats all published models strictly as "Author Year"', () => {
    expect(
      formatPublishedModelLabel({
        id: '04_egfrnf_egfr_nf',
        name: 'example2_starting_point.bngl',
        path: 'Published/Mitra2019/04-egfrnf/egfr_nf.bngl',
      })
    ).toBe('Mitra 2019');

    expect(
      formatPublishedModelLabel({
        id: '06_degranulation_model_tofit',
        name: 'of IgE receptor signaling',
        path: 'Published/Mitra2019/06-degranulation/model_tofit.bngl',
      })
    ).toBe('Mitra 2019');

    expect(
      formatPublishedModelLabel({
        id: 'Dallas',
        name: 'Dallas',
        path: 'Published/VaxAndVariants/Dallas/Dallas.bngl',
      })
    ).toBe('Mallela 2023');

    expect(
      formatPublishedModelLabel({
        id: 'ChylekFceRI_2014',
        name: 'Chylek 2014 (FceRI)',
        path: 'Published/ChylekFceRI2014/ChylekFceRI_2014.bngl',
      })
    ).toBe('Chylek 2014');

    expect(
      formatPublishedModelLabel({
        id: 'CaMKII_holo',
        name: 'Ordyan 2020: CaMKII holo',
        path: 'Published/Ordyan2020/CaMKIIholo/CaMKII_holo.bngl',
      })
    ).toBe('Ordyan 2020');

    expect(
      formatPublishedModelLabel({
        id: 'PyBNF_fitting_setup_190127_CHO_EGFR_forBNF',
        name: 'PyBNF-fitting-setup',
        path: 'Published/Salazar-Cavazos2019/PyBNF-fitting-setup/190127_CHO_EGFR_forBNF.bngl',
      })
    ).toBe('Salazar-Cavazos 2019');

    expect(
      formatPublishedModelLabel({
        id: 'vilar_2002b',
        name: 'Vilar 2002b',
        path: 'Published/vilar2002b/vilar_2002b.bngl',
      })
    ).toBe('Vilar 2002');
  });

  it('replaces unhelpful filename/changelog descriptions with readable submodel context', () => {
    const desc = formatPublishedModelDescription(
      {
        id: '04_egfrnf_egfr_nf',
        name: 'example2_starting_point.bngl',
        path: 'Published/Mitra2019/04-egfrnf/egfr_nf.bngl',
        description: 'Filename: example2_starting_point.bngl',
      },
      'Mitra 2019'
    );
    expect(desc).not.toContain('Filename:');
    expect(desc.toLowerCase()).toContain('egfr');
  });

  it('identifies Published/ paths vs Tutorials/ paths', () => {
    expect(isPublishedModelPath('Published/An2009/An_2009.bngl')).toBe(true);
    expect(isPublishedModelPath('Tutorials/General/simple/simple.bngl')).toBe(false);
  });
});
