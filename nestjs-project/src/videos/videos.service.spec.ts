import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidPartNumberException,
  UploadNotInProgressException,
  UploadSizeMismatchException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { VIDEO_PROCESSING_QUEUE } from '../queue/video-processing.contract';
import { Channel } from '../channels/entities/channel.entity';
import { sourceKey, thumbnailKey } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';

const USER_ID = 'user-1';
const CHANNEL_ID = 'channel-1';
const UPLOAD_ID = 'upload-abc';

function makeDto(overrides: Partial<CreateVideoDto> = {}): CreateVideoDto {
  return {
    filename: 'Minhas Férias.mp4',
    sizeBytes: 134217729,
    contentType: 'video/mp4',
    ...overrides,
  };
}

function makePgError(code: string, constraint: string): QueryFailedError {
  return Object.assign(new QueryFailedError('INSERT', [], new Error()), {
    code,
    constraint,
  });
}

describe('VideosService', () => {
  let service: VideosService;
  let repository: {
    create: jest.Mock;
    insert: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
  };
  let channelsService: { findByUserId: jest.Mock };
  let storageService: {
    createMultipartUpload: jest.Mock;
    abortMultipartUpload: jest.Mock;
    presignUploadPart: jest.Mock;
    listParts: jest.Mock;
    completeMultipartUpload: jest.Mock;
    presignGetObject: jest.Mock;
  };
  let queue: { add: jest.Mock };

  beforeEach(async () => {
    repository = {
      create: jest.fn((fields: Partial<Video>) =>
        Object.assign(new Video(), fields),
      ),
      insert: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    channelsService = {
      findByUserId: jest
        .fn()
        .mockResolvedValue(Object.assign(new Channel(), { id: CHANNEL_ID })),
    };
    storageService = {
      createMultipartUpload: jest.fn().mockResolvedValue(UPLOAD_ID),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      presignUploadPart: jest.fn(
        (_key: string, _uploadId: string, partNumber: number) =>
          Promise.resolve(`https://storage.test/part-${partNumber}`),
      ),
      listParts: jest.fn().mockResolvedValue([]),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      presignGetObject: jest
        .fn()
        .mockResolvedValue('https://storage.test/thumbnail.jpg?signed'),
    };
    queue = { add: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  function insertedVideo(call = 0): Video {
    return (repository.insert.mock.calls[call] as [Video])[0];
  }

  describe('createDraft', () => {
    it('should derive the title from the filename without its extension', async () => {
      await service.createDraft(USER_ID, makeDto());

      expect(insertedVideo().title).toBe('Minhas Férias');
    });

    it('should strip only the last extension from the title', async () => {
      await service.createDraft(
        USER_ID,
        makeDto({ filename: 'trip.part1.webm', contentType: 'video/webm' }),
      );

      expect(insertedVideo().title).toBe('trip.part1');
    });

    it('should keep a filename without extension as the title', async () => {
      await service.createDraft(USER_ID, makeDto({ filename: 'holiday' }));

      expect(insertedVideo().title).toBe('holiday');
    });

    it('should truncate the title to 100 characters', async () => {
      const longName = `${'á'.repeat(120)}.mp4`;

      await service.createDraft(USER_ID, makeDto({ filename: longName }));

      expect(insertedVideo().title).toBe('á'.repeat(100));
    });

    it('should persist a draft in the caller channel and return the upload session', async () => {
      const result = await service.createDraft(USER_ID, makeDto());

      const video = insertedVideo();
      expect(channelsService.findByUserId).toHaveBeenCalledWith(USER_ID);
      expect(storageService.createMultipartUpload).toHaveBeenCalledWith(
        sourceKey(video.id),
        'video/mp4',
      );
      expect(video).toMatchObject({
        channel_id: CHANNEL_ID,
        status: VideoStatus.DRAFT,
        originalFilename: 'Minhas Férias.mp4',
        sizeBytes: 134217729,
        mimeType: 'video/mp4',
        uploadId: UPLOAD_ID,
      });
      expect(result).toEqual({
        id: video.id,
        public_id: video.public_id,
        uploadId: UPLOAD_ID,
        partSize: 67108864,
        partCount: 3,
      });
    });

    it('should regenerate public_id and retry when the unique index collides', async () => {
      repository.insert
        .mockRejectedValueOnce(makePgError('23505', 'IDX_videos_public_id'))
        .mockResolvedValueOnce(undefined);

      const result = await service.createDraft(USER_ID, makeDto());

      expect(repository.insert).toHaveBeenCalledTimes(2);
      expect(insertedVideo(1).id).toBe(insertedVideo(0).id);
      expect(insertedVideo(1).public_id).not.toBe(insertedVideo(0).public_id);
      expect(result.public_id).toBe(insertedVideo(1).public_id);
      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should abort the multipart upload and rethrow after 3 public_id collisions', async () => {
      const collision = makePgError('23505', 'IDX_videos_public_id');
      repository.insert.mockRejectedValue(collision);

      await expect(service.createDraft(USER_ID, makeDto())).rejects.toBe(
        collision,
      );

      expect(repository.insert).toHaveBeenCalledTimes(3);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        sourceKey(insertedVideo().id),
        UPLOAD_ID,
      );
    });

    it('should abort the multipart upload and rethrow when persistence fails', async () => {
      const failure = makePgError('23503', 'FK_videos_channel');
      repository.insert.mockRejectedValue(failure);

      await expect(service.createDraft(USER_ID, makeDto())).rejects.toBe(
        failure,
      );

      expect(repository.insert).toHaveBeenCalledTimes(1);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        sourceKey(insertedVideo().id),
        UPLOAD_ID,
      );
    });

    it('should fail without touching storage when the user has no channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await expect(service.createDraft(USER_ID, makeDto())).rejects.toThrow(
        /No channel found/,
      );

      expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
      expect(repository.insert).not.toHaveBeenCalled();
    });
  });

  const VIDEO_ID = '7d0f6c1e-4b8a-4c1e-9f3a-2a6b5c4d3e2f';

  function makeVideo(overrides: Partial<Video> = {}): Video {
    return Object.assign(new Video(), {
      id: VIDEO_ID,
      public_id: 'abcdefghijk',
      channel_id: CHANNEL_ID,
      status: VideoStatus.DRAFT,
      sizeBytes: 134217729,
      uploadId: UPLOAD_ID,
      ...overrides,
    });
  }

  describe('findOwnedOrFail', () => {
    it('should look the video up by id scoped to the caller channel', async () => {
      const video = makeVideo();
      repository.findOne.mockResolvedValue(video);

      await expect(service.findOwnedOrFail(USER_ID, VIDEO_ID)).resolves.toBe(
        video,
      );

      expect(repository.findOne).toHaveBeenCalledWith({
        where: { id: VIDEO_ID, channel_id: CHANNEL_ID },
      });
    });

    it('should throw VideoNotFoundException when the video does not exist or belongs to another channel', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.findOwnedOrFail(USER_ID, VIDEO_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should throw VideoNotFoundException without querying videos when the caller has no channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await expect(
        service.findOwnedOrFail(USER_ID, VIDEO_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(repository.findOne).not.toHaveBeenCalled();
    });
  });

  describe('getUploadParts', () => {
    it('should sign each requested part with a 3600 s TTL and list stored parts', async () => {
      repository.findOne.mockResolvedValue(makeVideo());
      const stored = [{ partNumber: 1, etag: '"etag-1"', size: 67108864 }];
      storageService.listParts.mockResolvedValue(stored);

      const result = await service.getUploadParts(USER_ID, VIDEO_ID, [2, 3]);

      expect(storageService.presignUploadPart).toHaveBeenCalledWith(
        sourceKey(VIDEO_ID),
        UPLOAD_ID,
        2,
        3600,
      );
      expect(storageService.presignUploadPart).toHaveBeenCalledWith(
        sourceKey(VIDEO_ID),
        UPLOAD_ID,
        3,
        3600,
      );
      expect(storageService.listParts).toHaveBeenCalledWith(
        sourceKey(VIDEO_ID),
        UPLOAD_ID,
      );
      expect(result).toEqual({
        parts: [
          { partNumber: 2, url: 'https://storage.test/part-2' },
          { partNumber: 3, url: 'https://storage.test/part-3' },
        ],
        uploadedParts: stored,
      });
    });

    it('should throw VideoNotFoundException when the caller does not own the video', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getUploadParts(USER_ID, VIDEO_ID, [1]),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(storageService.presignUploadPart).not.toHaveBeenCalled();
    });

    it('should throw UploadNotInProgressException when the video is no longer a draft', async () => {
      repository.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.getUploadParts(USER_ID, VIDEO_ID, [1]),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);
      expect(storageService.presignUploadPart).not.toHaveBeenCalled();
    });

    it('should throw InvalidPartNumberException when a part number exceeds the part count', async () => {
      repository.findOne.mockResolvedValue(makeVideo());

      await expect(
        service.getUploadParts(USER_ID, VIDEO_ID, [1, 4]),
      ).rejects.toBeInstanceOf(InvalidPartNumberException);
      expect(storageService.presignUploadPart).not.toHaveBeenCalled();
    });

    it('should accept the last part number of the video', async () => {
      repository.findOne.mockResolvedValue(makeVideo());

      const result = await service.getUploadParts(USER_ID, VIDEO_ID, [3]);

      expect(result.parts).toEqual([
        { partNumber: 3, url: 'https://storage.test/part-3' },
      ]);
    });
  });

  describe('completeUpload', () => {
    const STORED_PARTS = [
      { partNumber: 1, etag: '"etag-1"', size: 67108864 },
      { partNumber: 2, etag: '"etag-2"', size: 67108864 },
      { partNumber: 3, etag: '"etag-3"', size: 1 },
    ];
    const CLIENT_PARTS = STORED_PARTS.map(({ partNumber, etag }) => ({
      partNumber,
      etag,
    }));

    beforeEach(() => {
      repository.findOne.mockResolvedValue(makeVideo());
      storageService.listParts.mockResolvedValue(STORED_PARTS);
    });

    it('should complete the multipart upload, move the video to processing and enqueue the job', async () => {
      const result = await service.completeUpload(
        USER_ID,
        VIDEO_ID,
        CLIENT_PARTS,
      );

      expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
        sourceKey(VIDEO_ID),
        UPLOAD_ID,
        CLIENT_PARTS,
      );
      expect(repository.update).toHaveBeenCalledWith(
        { id: VIDEO_ID, status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING },
      );
      expect(queue.add).toHaveBeenCalledWith(
        'process-video',
        { videoId: VIDEO_ID },
        {
          attempts: 3,
          backoff: { type: 'exponential', delay: 10000 },
          removeOnComplete: { age: 3600, count: 1000 },
          removeOnFail: { age: 86400 },
          jobId: VIDEO_ID,
        },
      );
      expect(result).toEqual({ id: VIDEO_ID, status: VideoStatus.PROCESSING });
    });

    it('should match ETags with or without surrounding quotes', async () => {
      const unquoted = CLIENT_PARTS.map((part) => ({
        ...part,
        etag: part.etag.replace(/"/g, ''),
      }));

      await service.completeUpload(USER_ID, VIDEO_ID, unquoted);

      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    it('should keep the draft and not enqueue when the stored size differs from the declared size', async () => {
      storageService.listParts.mockResolvedValue(STORED_PARTS.slice(0, 2));

      await expect(
        service.completeUpload(USER_ID, VIDEO_ID, CLIENT_PARTS),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);

      expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('should not count parts the client omits or lists with a mismatching ETag', async () => {
      const wrongEtag = [
        CLIENT_PARTS[0],
        { partNumber: 2, etag: '"other-etag"' },
        CLIENT_PARTS[2],
      ];

      await expect(
        service.completeUpload(USER_ID, VIDEO_ID, wrongEtag),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);
      await expect(
        service.completeUpload(USER_ID, VIDEO_ID, CLIENT_PARTS.slice(0, 2)),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);

      expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it('should throw UploadNotInProgressException when the video is no longer a draft', async () => {
      repository.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.completeUpload(USER_ID, VIDEO_ID, CLIENT_PARTS),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);

      expect(storageService.listParts).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('should throw UploadNotInProgressException without enqueueing when the conditional update affects no rows', async () => {
      repository.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.completeUpload(USER_ID, VIDEO_ID, CLIENT_PARTS),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);

      expect(queue.add).not.toHaveBeenCalled();
    });

    it('should throw VideoNotFoundException when the caller does not own the video', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.completeUpload(USER_ID, VIDEO_ID, CLIENT_PARTS),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should propagate a queue failure', async () => {
      const failure = new Error('queue down');
      queue.add.mockRejectedValue(failure);

      await expect(
        service.completeUpload(USER_ID, VIDEO_ID, CLIENT_PARTS),
      ).rejects.toBe(failure);
    });
  });

  describe('findOwnedDetail', () => {
    const CREATED_AT = new Date('2026-12-14T10:00:00Z');
    const UPDATED_AT = new Date('2026-12-14T10:05:00Z');

    function storedVideo(overrides: Partial<Video> = {}): Video {
      return makeVideo({
        title: 'clip',
        originalFilename: 'clip.mp4',
        mimeType: 'video/mp4',
        durationMs: null,
        width: null,
        height: null,
        videoCodec: null,
        audioCodec: null,
        failureReason: null,
        created_at: CREATED_AT,
        updated_at: UPDATED_AT,
        ...overrides,
      });
    }

    it('should include a public presigned thumbnail URL (3600 s) when the video is ready', async () => {
      repository.findOne.mockResolvedValue(
        storedVideo({
          status: VideoStatus.READY,
          durationMs: 2000,
          width: 320,
          height: 240,
          videoCodec: 'h264',
          audioCodec: 'aac',
        }),
      );

      const result = await service.findOwnedDetail(USER_ID, VIDEO_ID);

      expect(storageService.presignGetObject).toHaveBeenCalledWith(
        thumbnailKey(VIDEO_ID),
        3600,
        { endpoint: 'public' },
      );
      expect(result).toMatchObject({
        status: VideoStatus.READY,
        durationMs: 2000,
        width: 320,
        height: 240,
        videoCodec: 'h264',
        audioCodec: 'aac',
        thumbnailUrl: 'https://storage.test/thumbnail.jpg?signed',
      });
    });

    it('should return null thumbnail and metadata for a draft without presigning', async () => {
      repository.findOne.mockResolvedValue(storedVideo());

      const result = await service.findOwnedDetail(USER_ID, VIDEO_ID);

      expect(storageService.presignGetObject).not.toHaveBeenCalled();
      expect(result).toEqual({
        id: VIDEO_ID,
        public_id: 'abcdefghijk',
        title: 'clip',
        status: VideoStatus.DRAFT,
        originalFilename: 'clip.mp4',
        sizeBytes: 134217729,
        mimeType: 'video/mp4',
        durationMs: null,
        width: null,
        height: null,
        videoCodec: null,
        audioCodec: null,
        failureReason: null,
        thumbnailUrl: null,
        created_at: CREATED_AT,
        updated_at: UPDATED_AT,
      });
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.FAILED])(
      'should not presign a thumbnail for a %s video',
      async (status) => {
        repository.findOne.mockResolvedValue(
          storedVideo({
            status,
            failureReason:
              status === VideoStatus.FAILED ? 'UNSUPPORTED_FORMAT' : null,
          }),
        );

        const result = await service.findOwnedDetail(USER_ID, VIDEO_ID);

        expect(result.thumbnailUrl).toBeNull();
        expect(storageService.presignGetObject).not.toHaveBeenCalled();
      },
    );

    it('should expose the failure reason of a failed video', async () => {
      repository.findOne.mockResolvedValue(
        storedVideo({
          status: VideoStatus.FAILED,
          failureReason: 'CORRUPT_FILE',
        }),
      );

      const result = await service.findOwnedDetail(USER_ID, VIDEO_ID);

      expect(result.failureReason).toBe('CORRUPT_FILE');
    });

    it('should throw VideoNotFoundException when the caller does not own the video', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.findOwnedDetail(USER_ID, VIDEO_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });
  describe('getStreamUrl / getDownloadUrl', () => {
    const PUBLIC_ID = 'abcdefghijk';

    beforeEach(() => {
      repository.findOne.mockResolvedValue(
        makeVideo({
          status: VideoStatus.READY,
          originalFilename: 'Vídeo de Férias.mp4',
        }),
      );
    });

    it('should look the video up by public_id, caller channel and ready status', async () => {
      await service.getStreamUrl(USER_ID, PUBLIC_ID);

      expect(repository.findOne).toHaveBeenCalledWith({
        where: {
          public_id: PUBLIC_ID,
          channel_id: CHANNEL_ID,
          status: VideoStatus.READY,
        },
      });
    });

    it('should presign the source on the public endpoint for 3600 s when streaming', async () => {
      const url = await service.getStreamUrl(USER_ID, PUBLIC_ID);

      expect(storageService.presignGetObject).toHaveBeenCalledWith(
        sourceKey(VIDEO_ID),
        3600,
        { endpoint: 'public' },
      );
      expect(url).toBe('https://storage.test/thumbnail.jpg?signed');
    });

    it('should presign the source for 900 s with an attachment disposition when downloading', async () => {
      await service.getDownloadUrl(USER_ID, PUBLIC_ID);

      expect(storageService.presignGetObject).toHaveBeenCalledWith(
        sourceKey(VIDEO_ID),
        900,
        {
          endpoint: 'public',
          contentDisposition: `attachment; filename="Video de Ferias.mp4"; filename*=UTF-8''V%C3%ADdeo%20de%20F%C3%A9rias.mp4`,
        },
      );
    });

    it('should throw VideoNotFoundException when no ready video of the caller matches (missing, not ready or other channel)', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getStreamUrl(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await expect(
        service.getDownloadUrl(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(storageService.presignGetObject).not.toHaveBeenCalled();
    });

    it('should throw VideoNotFoundException without querying videos when the caller has no channel', async () => {
      channelsService.findByUserId.mockResolvedValue(null);

      await expect(
        service.getDownloadUrl(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(repository.findOne).not.toHaveBeenCalled();
    });
  });
});
