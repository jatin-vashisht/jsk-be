import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { AuthModule } from '../auth/auth.module';
import { MeController } from './me.controller';
import { MeService } from './me.service';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';

/** Staff accounts (super admin) and "Your account" settings (/me, everyone for themselves). */
@Module({ imports: [AuthModule, FilesModule], controllers: [StaffController, MeController], providers: [StaffService, MeService], exports: [StaffService] })
export class StaffModule {}
