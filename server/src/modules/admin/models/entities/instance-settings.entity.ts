export class InstanceSettingsEntity {
    registrationEnabled: boolean;
    instanceOwner: string;
    mcpEnabled: boolean;
    /** Whether `BACKEND_URL` and `FRONTEND_URL` are set, which MCP requires. */
    mcpAvailable: boolean;
    mcpServerUrl: string;

    constructor(partial: Partial<InstanceSettingsEntity>) {
        Object.assign(this, partial);
    }
}
