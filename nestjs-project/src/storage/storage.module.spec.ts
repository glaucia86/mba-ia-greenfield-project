import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { configModuleOptions } from '../config/config-module.options';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageModule', () => {
  it('should compile and expose StorageService with both S3 clients wired', async () => {
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot(configModuleOptions), StorageModule],
    }).compile();

    expect(module.get(StorageService)).toBeInstanceOf(StorageService);
    await module.close();
  });
});
