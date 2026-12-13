import {
  evalJsonPath,
  evalJsonPathFirstString,
  evalJsonPathStrings,
} from './json-path.util';

describe('json-path.util', () => {
  it('evaluates girigiri nested wildcard paths', () => {
    const payload = {
      code: 1,
      info: {
        rows: [
          { vod_id: 26879, vod_name: '葬送的芙莉莲 第二季' },
          { vod_id: 1001, vod_name: '葬送的芙莉莲' },
        ],
      },
    };
    expect(evalJsonPathStrings(payload, '$.info.rows[*].vod_id')).toEqual([
      '26879',
      '1001',
    ]);
    expect(evalJsonPathStrings(payload, '$.info.rows[*].vod_name')).toEqual([
      '葬送的芙莉莲 第二季',
      '葬送的芙莉莲',
    ]);
  });

  it('evaluates bracketed single and multi-key selectors', () => {
    const list = [
      { id: 1453, title: '葬送的芙莉莲' },
      { id: 2065, name: '葬送的芙莉莲 第二季' },
    ];
    expect(evalJsonPathStrings(list, "$[*]['title','name']")).toEqual([
      '葬送的芙莉莲',
      '葬送的芙莉莲 第二季',
    ]);
    expect(evalJsonPathStrings({ list }, "$.list[*]['id']")).toEqual([
      '1453',
      '2065',
    ]);
  });

  it('supports root wildcard, numeric index, and returns empty for invalid path', () => {
    const arr = [
      { url: 'https://cdn.example.com/1.m3u8' },
      { url: 'https://cdn.example.com/2.m3u8' },
    ];
    expect(evalJsonPath(arr, '$[*]')).toHaveLength(2);
    expect(evalJsonPathFirstString(arr, '$[1].url')).toBe(
      'https://cdn.example.com/2.m3u8',
    );
    expect(evalJsonPath(arr, 'invalid.path')).toEqual([]);
  });
});
