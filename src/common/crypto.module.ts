import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { FieldCipher } from './crypto';

@Global()
@Module({
  providers: [{ provide: FieldCipher, inject: [ENV], useFactory: (env: Env) => new FieldCipher(env.FIELD_ENCRYPTION_KEY) }],
  exports: [FieldCipher],
})
export class CryptoModule {}
