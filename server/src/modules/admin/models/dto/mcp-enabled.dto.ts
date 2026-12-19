import {IsBoolean, IsNotEmpty} from "class-validator";

export class McpEnabledDto {
    @IsNotEmpty()
    @IsBoolean()
    mcpEnabled: boolean;

    constructor(partial: Partial<McpEnabledDto>) {
        Object.assign(this, partial);
    }
}
