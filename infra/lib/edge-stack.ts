import * as path from "path";
import * as cdk from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import { Construct } from "constructs";
import type { ApiStack } from "./api-stack";
import type { CollabStack } from "./collab-stack";

interface EdgeStackProps extends cdk.StackProps {
  api: ApiStack;
  collab: CollabStack;
}

/**
 * One CloudFront distribution on its default *.cloudfront.net certificate (D-36): the site from a private
 * bucket, `/documents*` from the HTTP API and `/ws*` from the collaboration ALB through a VPC origin. The
 * frontend uses same-host paths, so the build needs no deploy-time URLs.
 */
export class EdgeStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: EdgeStackProps) {
    super(scope, id, props);

    const siteBucket = new s3.Bucket(this, "SiteBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // Client-side routes (/doc/<id>, /login) serve index.html. Done per request instead of custom error
    // responses, which would also turn the API's 404s into 200s.
    const spaRoutes = new cloudfront.Function(this, "SpaRoutes", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        "function handler(event) { var r = event.request; if (!r.uri.includes('.')) r.uri = '/index.html'; return r; }"),
    });

    const apiDomain = cdk.Fn.select(2, cdk.Fn.split("/", props.api.httpApi.apiEndpoint));
    const dynamic = {
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
    };
    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "CollabCode",
      defaultRootObject: "index.html",
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        functionAssociations: [{ function: spaRoutes, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        // API Gateway needs its own Host header; everything else (Authorization, Origin) is forwarded.
        "/documents*": {
          ...dynamic,
          origin: new origins.HttpOrigin(apiDomain),
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
        // WebSocket upgrade needs Sec-WebSocket-Key and Sec-WebSocket-Version: forward all viewer headers.
        "/ws*": {
          ...dynamic,
          origin: origins.VpcOrigin.withApplicationLoadBalancer(props.collab.loadBalancer, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
            httpPort: 80,
            readTimeout: cdk.Duration.seconds(60),
          }),
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
        },
      },
    });

    new s3deploy.BucketDeployment(this, "Site", {
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ["/*"],
      sources: [s3deploy.Source.asset(path.join(__dirname, "../../frontend"), {
        exclude: ["node_modules", "dist", "test-results", "playwright-report", ".env*"],
        bundling: {
          image: cdk.DockerImage.fromRegistry("public.ecr.aws/docker/library/node:24-slim"),
          environment: {
            VITE_AUTH_MODE: "cognito",
            VITE_API_MODE: "remote",
            VITE_API_BASE_URL: "/",
            VITE_COLLAB_URL: "/ws",
            HOME: "/tmp",
          },
          command: ["bash", "-c", [
            "cp -R /asset-input/. /tmp/build && cd /tmp/build",
            "npm ci --cache /tmp/.npm --no-audit --no-fund",
            "npm run build",
            "cp -R dist/. /asset-output/",
          ].join(" && ")],
        },
      })],
    });

    new cdk.CfnOutput(this, "SiteUrl", { value: `https://${distribution.distributionDomainName}` });
  }
}
