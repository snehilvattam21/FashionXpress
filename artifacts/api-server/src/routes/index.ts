import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import authRouter from "./auth.js";
import customersRouter from "./customers.js";
import catalogRouter from "./catalog.js";
import wishlistRouter from "./wishlist.js";
import cartRouter from "./cart.js";
import bookingsRouter from "./bookings.js";
import executivesRouter from "./executives.js";
import notificationsRouter from "./notifications.js";
import adminRouter from "./admin.js";
import ordersRouter from "./orders.js";
import partnersRouter from "./partners.js";
import contentRouter from "./content.js";
import uploadRouter from "./upload.js";
import merchantsRouter from "./merchants.js";
import trialOrdersRouter from "./trial-orders.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(customersRouter);
router.use(catalogRouter);
router.use(wishlistRouter);
router.use(cartRouter);
router.use(bookingsRouter);
router.use(executivesRouter);
router.use(notificationsRouter);
router.use(adminRouter);
router.use(ordersRouter);
router.use(partnersRouter);
router.use(contentRouter);
router.use(uploadRouter);
router.use(merchantsRouter);
router.use(trialOrdersRouter);

export default router;
