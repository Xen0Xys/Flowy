import {McpAccountScope, McpLabelMode} from "../../../../../prisma/generated/enums";

export class McpSettingsEntity {
    /** Whether the instance owner turned MCP on. */
    instanceEnabled: boolean;
    /** URL to give MCP clients. */
    serverUrl: string;
    enabled: boolean;
    labelMode: McpLabelMode;
    writeEnabled: boolean;
    accountScope: McpAccountScope;
    accountIds: string[];

    constructor(partial: Partial<McpSettingsEntity>) {
        Object.assign(this, partial);
    }
}
