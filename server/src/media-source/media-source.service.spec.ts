import * as outbound from '../core/http/outbound';
import { MediaSourceService } from './media-source.service';

describe('MediaSourceService subscription parsing', () => {
  it('prefers top-level schemaVersion 2 mediaSources over legacy exportedMediaSourceDataList and preserves tier/channelTiers', async () => {
    const mockPayload = {
      schemaVersion: 2,
      mediaSources: [
        {
          factoryId: 'json-api',
          arguments: {
            name: '稀饭动漫 Next',
            tier: 0,
            searchConfig: { baseUrl: 'https://api.xifanacg.com' },
          },
        },
        {
          factoryId: 'web-selector',
          arguments: {
            name: 'girigiri愛動漫',
            tier: 1,
            channelTiers: { 简中: 0, 繁中: 1 },
            searchConfig: {
              subjectFormatId: 'json-path-indexed',
              searchUrl:
                'https://m3u8.girigirilove.com/api.php/Vod/get_list?vod_name={keyword}',
            },
          },
        },
      ],
      exportedMediaSourceDataList: {
        mediaSources: [
          {
            factoryId: 'web-selector',
            arguments: {
              name: '旧版兼容源',
              searchConfig: { searchUrl: 'https://legacy.example.com' },
            },
          },
        ],
      },
    };

    const getSpy = jest.spyOn(outbound, 'outboundGet').mockResolvedValueOnce({
      data: JSON.stringify(mockPayload),
    } as any);

    const svc = new MediaSourceService({} as any);
    const entries = await svc.fetchAndParse('https://sub.test/v2.json');

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      factoryId: 'json-api',
      name: '稀饭动漫 Next',
      tier: 0,
    });
    expect(entries[1]).toMatchObject({
      factoryId: 'web-selector',
      name: 'girigiri愛動漫',
      tier: 1,
      channelTiers: { 简中: 0, 繁中: 1 },
    });
    expect((svc as any).inferKind(entries)).toBe('web');

    getSpy.mockRestore();
  });
});
