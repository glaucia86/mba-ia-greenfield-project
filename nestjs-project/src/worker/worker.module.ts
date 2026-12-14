import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { configModuleOptions } from '../config/config-module.options';
import { databaseRootModule } from '../database/database-root.module';
import { queueRootModule } from '../queue/queue-root.module';
import { VIDEO_PROCESSING_QUEUE } from '../queue/video-processing.contract';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { MediaModule } from './media/media.module';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

// Video processing worker: no HTTP layer, no AuthModule. Channel and User are
// registered only because Video's relation graph (Video → Channel ↔ User)
// must be complete for TypeORM to build metadata.
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    databaseRootModule(),
    TypeOrmModule.forFeature([Video, Channel, User]),
    queueRootModule(),
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
    StorageModule,
    MediaModule,
  ],
  providers: [VideoProcessingService, VideoProcessor],
})
export class WorkerModule {}
