import { defineStore } from "pinia";
import { ref, watch } from "vue";
import { useSubscriptionStore } from "./subscription";
import Taro from "@tarojs/taro";
import {
  GetAccountInfo,
  LoginByCode,
  LoginByPassword,
  Register,
  RegisterCode,
  bbsLogout,
} from "@/api";
const initNECaptcha = import("../assets/captcha");

const EmptyUserInfo = {
  id: 0,
  nickname: "",
  avatar: "",
  username: "",
  desc: "",
  threads_cnt: 0,
  posts_cnt: 0,
  favourite_cnt: 0,
  group_id: 0,
};

export const useAccountStore = defineStore("account", () => {
  const is_login = ref(false);
  const loaded = ref(false);
  const user_info = ref({ ...EmptyUserInfo });
  const loginRequest = ref<{ type: "choose" | "password"; username?: string } | null>(null);
  const isH5 = process.env.TARO_ENV === "h5";
  const subscriptionStore = useSubscriptionStore();
  watch(() => user_info.value.id, id => {
    subscriptionStore.resetForAccount();
    if (id) {
      void subscriptionStore.getSetting();
      void subscriptionStore.getSeverSubscribe();
    }
  }, { flush: 'sync' });

  const useCaptcha = (captcha_id: string, type: "popup" | "verify") => {
    // 验证码组件的元素ID
    const elementID = "captcha_" + new Date().getTime();
    // 在小程序里获取网易验证码插件的元素
    const getElement = () => {
      const instance = Taro.getCurrentInstance();
      const page = instance.page;
      if (page && page.selectComponent) {
        const c = page.selectComponent("#" + elementID);
        return c as { popup: Function; verify: Function; reset: Function };
      }
      throw "not found captcha element";
    };

    // 在网易易盾生成的验证ID
    const captchaID = captcha_id;
    type OnVerified = (captchaCode: string) => void;
    type OnEnd = (error?: unknown) => void;
    let callback: OnVerified | undefined;
    let onEnd: OnEnd | undefined;
    const endVerification = (err?: unknown) => {
      const end = onEnd;
      callback = undefined;
      onEnd = undefined;
      end?.(err);
    };
    const close = () => endVerification();
    const error = (event: { detail: unknown }) => endVerification(event.detail || new Error("验证失败"));
    // 验证成功后的回调函数
    const verify = (event: { detail: [string, string] }) => {
      const [err, validate] = event.detail;
      if (err || !validate) {
        console.error("captcha validate error", err);
        // 答题失败时插件会刷新题目，同一次验证仍可继续。
        return;
      }
      const verified = callback;
      const failed = onEnd;
      callback = undefined;
      onEnd = undefined;
      if (!verified) return;
      try {
        getElement().reset();
      } catch (err) {
        failed?.(err);
        return;
      }
      verified(validate);
    };
    // 小程序中通过元素触发验证
    let tryVerify = async (callbackFunc: OnVerified, ended?: OnEnd) => {
      console.error("captcha try verify");
      callback = callbackFunc;
      onEnd = ended;
      const c = getElement();
      if (type === "popup") {
        // 强制验证
        c.popup();
      } else {
        // 无感知验证
        c.verify();
      }
    };
    // html5中通过函数触发验证
    if (isH5) {
      tryVerify = async (callbackFunc: OnVerified, ended?: OnEnd) => {
        const init = await initNECaptcha;
        init.default(
          {
            element: document.body,
            captchaId: captchaID,
            width: "320px",
            mode: type === "popup" ? "popup" : "bind",
            onVerify: (err: string, data?: { validate: string }) => {
              if (!err && data?.validate) callbackFunc(data.validate);
            },
            onClose: () => ended?.(),
          },
          function onload(instance) {
            try {
              if (type === "popup") {
                instance.popup();
              } else {
                instance.verify();
              }
            } catch (err) {
              ended?.(err);
            }
          },
          function onerror(err) {
            console.warn(err);
            ended?.(err || new Error("验证失败"));
          }
        );
      };
    }
    return { elementID, captchaID, verify, tryVerify, close, error };
  };
  // 智能验证，通过机器学习分析用户的环境和操作，可能会自动通过验证
  // 用于操作频繁且安全要求不高的场景，比如回帖和发帖
  const useSmartCaptcha = () => {
    return useCaptcha("f2c00d8c7cb64136a231e7f95f9c5e1a", "verify");
  };
  // 强制验证，相对于智能验证会自动通过，强制验证一定会弹出人机验证对话框
  // 用于操作不频繁但安全要求较高的场景，比如登录和注册
  const useForceCaptcha = () => {
    return useCaptcha("8f1fbf7524c54854b28039db8f97e771", "popup");
  };
  // 刷新用户信息
  const refreshInfo = async () => {
    return GetAccountInfo().then((info) => {
      loaded.value = true;
      is_login.value = true;
      user_info.value = {
        id: info.id,
        nickname: info.nickname,
        avatar: info.avatar,
        username: info.username,
        desc: info.desc,
        threads_cnt: info.threads_cnt,
        posts_cnt: info.posts_cnt,
        favourite_cnt: info.favourite_cnt,
        group_id: info.group_id,
      };
      return info;
    });
  };
  // 获取微信登录的code
  const getLoginCode = async () => {
    const { code } = await Taro.login({ timeout: 10000 });
    if (!code) {
      throw new Error("微信登录失败，请重试");
    }
    return code;
  };
  // 跳转到登录页面
  const gotoLogin = () => {
    loginRequest.value = { type: "choose" };
    return Taro.switchTab({
      url: "/pages/account/account",
    });
  };
  // 跳转到密码登录页面
  const gotoPasswordLogin = (username: string) => {
    loginRequest.value = { type: "password", username };
    return Taro.switchTab({
      url: "/pages/account/account",
    });
  };
  // 跳转到注册页面
  const gotoRegister = () => {
    return Taro.navigateTo({
      url: "/pages/register/register",
    });
  };
  // 使用微信账号登录
  const login = async () => {
    if (isH5) {
      const returnURL = encodeURIComponent(location.href);
      const redirectURL = encodeURIComponent(
        location.origin + "/api/v1/login/callback"
      );
      location.href = `/api/v1/login?return_url=${returnURL}&redirect_url=${redirectURL}`;
      throw "go to login";
    }
    const loginCode = await getLoginCode();
    await LoginByCode(loginCode);
    Taro.setStorageSync("forceLogoutFlag", false);
    await refreshInfo();
    // 判断是否弹窗提醒用户订阅消息
    const firstSubscribe = Taro.getStorageSync("firstSubscribe");
    if (!firstSubscribe) {
      subscriptionStore.loginSubscribeDialogVisible = true;
    }
  };
  const loginByPassword = async (
    captchaID: string,
    captchaCode: string,
    username: string,
    password: string
  ) => {
    const loginCode = await getLoginCode();
    const resp = await LoginByPassword(
      captchaID,
      captchaCode,
      loginCode,
      username,
      password
    );
    await refreshInfo();
    return resp.data;
  };
  const logout = async () => {
    const resp = await bbsLogout();
    if (isH5) {
      const url = new URL(resp.data.url);
      url.searchParams.set("callback", location.href);
      location.href = url.toString();
    }
    is_login.value = false;
    user_info.value = { ...EmptyUserInfo };
  };
  // 使用微信账号和手机号注册，为保证接口安全，这里传递的参数都是微信的code，后台用code从微信服务器查询实际信息
  const register = async (
    captchaID: string,
    captchaCode: string,
    phone: string,
    phoneCode: string
  ): Promise<{ loggedIn: boolean }> => {
    const loginCode = await getLoginCode();
    await Register(captchaID, captchaCode, loginCode, phone, phoneCode);
    try {
      await login();
      return { loggedIn: true };
    } catch (err) {
      // 账号已经创建成功，自动登录失败不能让调用方误以为注册失败。
      // 不记录 err 对象，避免把 Axios 请求体里的微信登录 code 写进日志。
      console.error(
        "register: account created but auto login failed",
        err instanceof Error ? err.message : err
      );
      return { loggedIn: is_login.value };
    }
  };
  const registerCode = async (
    captchaID: string,
    captchaCode: string,
    phone: string
  ) => {
    const loginCode = await getLoginCode();
    await RegisterCode(captchaID, captchaCode, phone, loginCode);
  };

  refreshInfo().catch((err) => {
    // 只有明确的未登录结果才清空状态，网络错误/超时不能当作登出。
    if (err === "no login" || err?.response?.status === 401) {
      is_login.value = false;
      user_info.value = { ...EmptyUserInfo };
      return;
    }
    console.warn(
      "initial account check failed",
      err instanceof Error ? err.message : err
    );
  }).finally(() => {
    loaded.value = true;
  });

  return {
    loaded,
    is_login,
    user_info,
    loginRequest,
    refreshInfo,
    login,
    loginByPassword,
    logout,
    register,
    registerCode,
    gotoLogin,
    gotoPasswordLogin,
    gotoRegister,
    useSmartCaptcha,
    useForceCaptcha,
  };
});
