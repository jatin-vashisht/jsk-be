import { Inject, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { JobRunner } from '../../infra/queue/queue';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';

@Injectable()
class FileJobs implements OnModuleInit {
  constructor(
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(FilesService) private readonly files: FilesService,
  ) {}
  onModuleInit() {
    this.runner.handle('files.cleanup', () => this.files.cleanup());
    this.runner.schedule('files-cleanup', 3_600_000, 'files.cleanup');
  }
}

/**
 * Files (backend plan M14, module 13). Members, loans, staff and reports use FilesService to attach
 * or store files; the bytes go to FileStorage (infra/storage: S3 or a local folder).
 */
@Module({ controllers: [FilesController], providers: [FilesService, FileJobs], exports: [FilesService] })
export class FilesModule {}
