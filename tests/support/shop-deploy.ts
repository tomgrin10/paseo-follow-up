/** An invented deploy check whose roles a test starts and stops: a small online shop's. */
export const SHOP_DEPLOY = { gcpProject: "acme-prod", serviceLabel: "app=shop", servicePrefix: "acme-shop-", roles: ["api", "site", "jobs"], registry: "us-central1-docker.pkg.dev", imagePath: "acme-prod/shop-images", images: ["shop-api", "shop-site"], buildShaEnv: "APP_BUILD_SHA" };
/** A Cloud Run service that runs one of its roles. */
export const shopService = (role: string) => ({ metadata: { name: `${SHOP_DEPLOY.servicePrefix}${role}-x`, labels: { "cloud.googleapis.com/location": "us-central1" } }, status: { conditions: [{ type: "Ready", status: "True" }], traffic: [{ revisionName: "new", percent: 100 }] } });
