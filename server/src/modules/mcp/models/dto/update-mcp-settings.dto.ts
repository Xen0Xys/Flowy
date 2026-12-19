import {ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsOptional, IsUUID} from "class-validator";
import {McpAccountScope, McpLabelMode} from "../../../../../prisma/generated/enums";

export class UpdateMcpSettingsDto {
    @IsOptional()
    @IsBoolean()
    enabled?: boolean;

    @IsOptional()
    @IsEnum(McpLabelMode)
    labelMode?: McpLabelMode;

    @IsOptional()
    @IsBoolean()
    writeEnabled?: boolean;

    @IsOptional()
    @IsEnum(McpAccountScope)
    accountScope?: McpAccountScope;

    @IsOptional()
    @IsArray()
    @ArrayMaxSize(500)
    @IsUUID("7", {each: true})
    accountIds?: string[];

    constructor(partial: Partial<UpdateMcpSettingsDto>) {
        Object.assign(this, partial);
    }
}
