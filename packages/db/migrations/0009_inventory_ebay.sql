ALTER TYPE "public"."order_channel" ADD VALUE 'ebay';--> statement-breakpoint
ALTER TYPE "public"."stock_reason" ADD VALUE 'ebay_sale';--> statement-breakpoint
CREATE TABLE "ebay_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"refresh_token_enc" text,
	"refresh_token_expires_at" timestamp with time zone,
	"access_token_enc" text,
	"access_token_expires_at" timestamp with time zone,
	"fulfillment_policy_id" text,
	"payment_policy_id" text,
	"return_policy_id" text,
	"merchant_location_key" text,
	"orders_synced_through" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"last_sync_error" text,
	"sync_lease_until" timestamp with time zone,
	"sync_again" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ebay_listings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"offer_id" text,
	"listing_id" text,
	"synced_quantity" integer,
	"synced_price_cents" integer,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sku_counters" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"next" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "external" jsonb;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "upc" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "condition" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "details" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "market_value_cents" integer;--> statement-breakpoint
ALTER TABLE "ebay_connections" ADD CONSTRAINT "ebay_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ebay_listings" ADD CONSTRAINT "ebay_listings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ebay_listings" ADD CONSTRAINT "ebay_listings_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sku_counters" ADD CONSTRAINT "sku_counters_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ebay_connections_ws" ON "ebay_connections" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ebay_listings_product" ON "ebay_listings" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "ebay_listings_ws" ON "ebay_listings" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_ws_channel_external" ON "orders" USING btree ("workspace_id","channel","external_id") WHERE external_id is not null;--> statement-breakpoint
CREATE INDEX "products_ws_upc" ON "products" USING btree ("workspace_id","upc");