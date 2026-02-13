import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import * as path from 'path';

const LAMBDA_MEMORY_MB = 256;
const LAMBDA_TIMEOUT_SECONDS = 30;
const LAMBDA_RESERVED_CONCURRENCY = 10;
const BEDROCK_MODEL_ID = 'us.anthropic.claude-3-5-sonnet-20241022-v2:0';
const DYNAMO_TABLE_NAME = 'GistArticles';
const API_STAGE_NAME = 'prod';
const API_THROTTLE_RATE = 10;
const API_THROTTLE_BURST = 20;

export class GistStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const frontendBucket = this.createFrontendBucket();
    const articlesTable = this.createArticlesTable();
    const distribution = this.createCloudFrontDistribution(frontendBucket);

    const allowedOrigin = `https://${distribution.distributionDomainName}`;
    const lambdaFunctions = this.createLambdaFunctions(articlesTable, allowedOrigin);

    const api = this.createApiGateway(lambdaFunctions, allowedOrigin);
    this.addApiOriginToDistribution(distribution, api);
    this.deployFrontend(frontendBucket, distribution);
    this.createOutputs(distribution, api, frontendBucket);
  }

  private createFrontendBucket(): s3.Bucket {
    return new s3.Bucket(this, 'FrontendBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      autoDeleteObjects: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
  }

  private createArticlesTable(): dynamodb.Table {
    const table = new dynamodb.Table(this, 'ArticlesTable', {
      tableName: DYNAMO_TABLE_NAME,
      partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    table.addGlobalSecondaryIndex({
      indexName: 'createdAt-index',
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    return table;
  }

  private createCloudFrontDistribution(frontendBucket: s3.Bucket): cloudfront.Distribution {
    return new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(frontendBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      defaultRootObject: 'index.html',
      errorResponses: [
        {
          httpStatus: 404,
          responseHttpStatus: 200,
          responsePagePath: '/index.html',
        },
      ],
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
    });
  }

  private createLambdaFunctions(
    articlesTable: dynamodb.Table,
    allowedOrigin: string,
  ): Record<string, lambda.Function> {
    const lambdasDirectory = path.join(__dirname, '../../backend/lambdas');
    const handlerNames = ['postArticle', 'getArticles', 'searchArticles'];

    const sharedEnvironment: Record<string, string> = {
      TABLE_NAME: articlesTable.tableName,
      BEDROCK_MODEL_ID,
      ALLOWED_ORIGIN: allowedOrigin,
    };

    const functions: Record<string, lambda.Function> = {};

    for (const handlerName of handlerNames) {
      const fn = new lambda.Function(this, `${handlerName}Function`, {
        runtime: lambda.Runtime.NODEJS_20_X,
        handler: `${handlerName}.handler`,
        code: lambda.Code.fromAsset(lambdasDirectory),
        memorySize: LAMBDA_MEMORY_MB,
        timeout: cdk.Duration.seconds(LAMBDA_TIMEOUT_SECONDS),
        reservedConcurrentExecutions: LAMBDA_RESERVED_CONCURRENCY,
        environment: sharedEnvironment,
      });

      articlesTable.grantReadWriteData(fn);
      functions[handlerName] = fn;
    }

    this.grantBedrockAccess(functions['postArticle']);

    return functions;
  }

  private grantBedrockAccess(lambdaFunction: lambda.Function): void {
    lambdaFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${this.region}::foundation-model/anthropic.*`,
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/us.anthropic.*`,
        ],
      }),
    );
  }

  private createApiGateway(
    lambdaFunctions: Record<string, lambda.Function>,
    allowedOrigin: string,
  ): apigateway.RestApi {
    const api = new apigateway.RestApi(this, 'GistApi', {
      restApiName: 'Gist API',
      deployOptions: {
        stageName: API_STAGE_NAME,
        throttlingRateLimit: API_THROTTLE_RATE,
        throttlingBurstLimit: API_THROTTLE_BURST,
      },
      defaultCorsPreflightOptions: {
        allowOrigins: [allowedOrigin],
        allowMethods: ['GET', 'POST', 'OPTIONS'],
        allowHeaders: ['Content-Type'],
      },
    });

    const apiResource = api.root.addResource('api');

    const articlesResource = apiResource.addResource('articles');
    articlesResource.addMethod('POST', new apigateway.LambdaIntegration(lambdaFunctions['postArticle']));
    articlesResource.addMethod('GET', new apigateway.LambdaIntegration(lambdaFunctions['getArticles']));

    const searchResource = apiResource.addResource('search');
    searchResource.addMethod('GET', new apigateway.LambdaIntegration(lambdaFunctions['searchArticles']));

    return api;
  }

  private addApiOriginToDistribution(
    distribution: cloudfront.Distribution,
    api: apigateway.RestApi,
  ): void {
    const apiDomainName = `${api.restApiId}.execute-api.${this.region}.amazonaws.com`;

    const apiOrigin = new origins.HttpOrigin(apiDomainName, {
      originPath: `/${API_STAGE_NAME}`,
    });

    distribution.addBehavior('/api/*', apiOrigin, {
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    });
  }

  private deployFrontend(
    frontendBucket: s3.Bucket,
    distribution: cloudfront.Distribution,
  ): void {
    new s3deploy.BucketDeployment(this, 'FrontendDeployment', {
      sources: [s3deploy.Source.asset(path.join(__dirname, '../../frontend'))],
      destinationBucket: frontendBucket,
      distribution,
      distributionPaths: ['/*'],
    });
  }

  private createOutputs(
    distribution: cloudfront.Distribution,
    api: apigateway.RestApi,
    frontendBucket: s3.Bucket,
  ): void {
    new cdk.CfnOutput(this, 'CloudFrontURL', {
      value: `https://${distribution.distributionDomainName}`,
    });

    new cdk.CfnOutput(this, 'ApiGatewayURL', {
      value: api.url,
    });

    new cdk.CfnOutput(this, 'S3BucketName', {
      value: frontendBucket.bucketName,
    });
  }
}
