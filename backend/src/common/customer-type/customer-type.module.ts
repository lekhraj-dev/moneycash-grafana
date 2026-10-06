import { Global, Module } from '@nestjs/common';
import { CustomerTypeService } from './customer-type.service';

@Global()
@Module({
  providers: [CustomerTypeService],
  exports: [CustomerTypeService],
})
export class CustomerTypeModule {}
