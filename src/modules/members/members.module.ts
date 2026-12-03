import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module';
import { CashModule } from '../cash/cash.module';
import { StaffModule } from '../staff/staff.module';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';

/** Members & KYC. Uses StaffService for "registered/verified/approved by" names. */
@Module({ imports: [StaffModule, AccountsModule, CashModule], controllers: [MembersController], providers: [MembersService], exports: [MembersService] })
export class MembersModule {}
