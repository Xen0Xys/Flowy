import {Module} from "@nestjs/common";
import {ClientMetadataFetcher} from "./client-metadata.fetcher";
import {OAuthClientService} from "./oauth-client.service";
import {OAuthController} from "./oauth.controller";
import {OAuthMetadataService} from "./oauth-metadata.service";
import {OAuthService} from "./oauth.service";

@Module({
    controllers: [OAuthController],
    providers: [OAuthService, OAuthClientService, ClientMetadataFetcher, OAuthMetadataService],
    exports: [OAuthService],
})
export class OAuthModule {}
