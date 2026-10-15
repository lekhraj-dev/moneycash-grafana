import type {Prisma} from '@prisma/client';
import {SettingKey} from '../../src/common/constants/setting.constants';

export async function seedSetting(prisma: Prisma.TransactionClient) {
    for (const setting of Object.values(SettingKey)) {
        const seedActive = (setting as { seedActive?: boolean }).seedActive !== false;
        await prisma.setting.upsert({
            where: {key: setting.key},
            update: seedActive
                ? {
                    value: setting.default,
                    description: setting.description,
                    isActive: true,
                }
                : { description: setting.description },
            create: {
                key: setting.key,
                value: setting.default,
                description: setting.description,
                isActive: seedActive,
            }
        });
    }

    console.log(`Settings seeded (${Object.values(SettingKey).length} records)`);
}
