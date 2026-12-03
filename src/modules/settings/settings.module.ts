import { Module } from '@nestjs/common';
import { StaffModule } from '../staff/staff.module';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

/** Society settings, daily limit rules and branches. The read-only SocietyPolicy lives in SettingsCoreModule (global). */
@Module({ imports: [StaffModule], controllers: [SettingsController], providers: [SettingsService], exports: [SettingsService] })
export class SettingsModule {}
