import {Type} from "class-transformer";
import {IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min} from "class-validator";
import {AuditOperation, AuditSource} from "../../../../../prisma/generated/enums";

export class ListAuditLogsDto {
    @Type(() => Number)
    @IsInt()
    @Min(1)
    page: number = 1;

    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100)
    pageSize: number = 50;

    @IsOptional()
    @IsUUID("7")
    accountId?: string;

    @IsOptional()
    @IsEnum(AuditSource)
    source?: AuditSource;

    @IsOptional()
    @IsEnum(AuditOperation)
    operation?: AuditOperation;

    /** Prefix match, e.g. `transaction.` */
    @IsOptional()
    @IsString()
    @Length(1, 64)
    action?: string;

    @IsOptional()
    @IsDateString()
    from?: string;

    @IsOptional()
    @IsDateString()
    to?: string;
}

export class AdminListAuditLogsDto extends ListAuditLogsDto {
    @IsOptional()
    @IsUUID("7")
    actorUserId?: string;
}
