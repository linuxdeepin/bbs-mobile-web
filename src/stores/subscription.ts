import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import Taro from '@tarojs/taro';
import { usePromptStore } from '@/stores';
import { MessageSubscriptionList, MessageSubscription, MessageUnSubscription, MessageSubscriptionListResponse } from '@/api';

export const useSubscriptionStore = defineStore('subscription', () => {
  // 模板id
  const templIds = ['39N73zpCZ5KZ3SF0NBvDi661mA5yt74X6XAqrsrOZVc'];
  // 服务器订阅状态
  const serverSubscribed = reactive<MessageSubscriptionListResponse>({
    Status: "reject",
    MessageSent: true,
    TemplateID: "39N73zpCZ5KZ3SF0NBvDi661mA5yt74X6XAqrsrOZVc"
  });
  // 小程序设置信息
  const settings = ref<Taro.getSetting.SuccessCallbackResult>();
  const prompt = usePromptStore();
  const isH5 = process.env.TARO_ENV === 'h5';
  // 订阅没有勾选“总是保持以上选择，不再询问”时的弹窗
  const subscribeDialogVisible = ref(false);
  // 自动订阅成功通知
  const autoSubscribeNotify = reactive({
    visible: false,
    text: "自动订阅成功",
    type: "primary"
  });
  // 登录界面消息订阅弹窗
  const loginSubscribeDialogVisible = ref(false);

  const oneTimeGrant = ref(false);
  const isSubscribe = computed(() => {
    const permission = settings.value?.subscriptionsSetting;
    const state = permission?.itemSettings?.[templIds[0]];
    if (permission?.mainSwitch === false || state === 'reject' || state === 'ban') return false;
    const remembered = permission?.mainSwitch === true && state === 'accept';
    return (remembered || oneTimeGrant.value) && serverSubscribed.Status === 'accept' && !serverSubscribed.MessageSent;
  })

  let statusRequest = 0;
  let settingsRequest = 0;
  let changing = false;
  let session = 0;
  const resetForAccount = () => {
    session++;
    statusRequest++;
    settingsRequest++;
    settings.value = undefined;
    changing = false;
    oneTimeGrant.value = false;
    serverSubscribed.Status = "reject";
    serverSubscribed.MessageSent = true;
    subscribeDialogVisible.value = false;
    loginSubscribeDialogVisible.value = false;
    autoSubscribeNotify.visible = false;
  };

  const changeSubscription = async (failure: string, action: (accountSession: number) => Promise<void>) => {
    if (isH5 || changing) return;
    const accountSession = session;
    changing = true;
    try {
      await action(accountSession);
    } catch (error) {
      if (session === accountSession) {
        console.warn(failure, error);
        prompt.showToast("fail", failure);
      }
    } finally {
      if (session === accountSession) changing = false;
    }
  };

  // 获取系统设置
  const getSetting = async () => {
    if (isH5) return;
    const request = ++settingsRequest;
    try {
      const res = await Taro.getSetting({ withSubscriptions: true });
      if (request === settingsRequest) {
        settings.value = res;
        const permission = res.subscriptionsSetting;
        const choice = permission?.itemSettings?.[templIds[0]];
        if (permission?.mainSwitch === false || choice === 'reject' || choice === 'ban') oneTimeGrant.value = false;
        return permission;
      }
    } catch (error) {
      console.warn("获取微信订阅设置失败", error);
    }
  }

  // 获取服务器订阅状态
  const getSeverSubscribe = async () => {
    if (isH5) return;
    const request = ++statusRequest;
    try {
      const res = await MessageSubscriptionList();
      if (request !== statusRequest) return;
      const item = res.data.find(item => item.TemplateID === templIds[0]);
      serverSubscribed.Status = item?.Status ?? "reject";
      serverSubscribed.MessageSent = item?.MessageSent ?? true;
      if (!item || item.Status !== 'accept' || item.MessageSent) oneTimeGrant.value = false;
    } catch (error) {
      console.warn("获取消息订阅状态失败", error);
    }
  }

  // 从点击事件直接请求授权，避免丢失微信要求的用户手势。
  const requestSubscription = async (accountSession: number) => {
    const result = await Taro.requestSubscribeMessage({
      tmplIds: templIds,
      entityIds: templIds,
    });
    if (session !== accountSession) return false;
    settingsRequest++;
    const accepted = templIds.filter(id => result[id] === 'accept');
    if (!accepted.length) {
      // 此次用户选择比之前读取的授权设置更新。
      settings.value = undefined;
      oneTimeGrant.value = false;
      return false;
    }

    await MessageSubscription(accepted);
    if (session !== accountSession) return false;
    oneTimeGrant.value = true;
    serverSubscribed.Status = "accept";
    serverSubscribed.MessageSent = false;
    void getSeverSubscribe();
    return true;
  }

  // 用户主动订阅
  const subscribeMessage = () => changeSubscription("订阅失败,请稍后再试", async accountSession => {
    const accepted = await requestSubscription(accountSession);
    if (session !== accountSession) return;
    if (!accepted) {
      prompt.showToast("text", "未开启消息订阅");
      return;
    }
    settings.value = undefined;
    prompt.showToast("success", "订阅成功");
    void getSetting().then(permission => {
      if (session === accountSession && permission?.mainSwitch && !permission.itemSettings?.[templIds[0]] && serverSubscribed.Status === "accept") {
        subscribeDialogVisible.value = true;
      }
    });
    try {
      Taro.setStorageSync("firstSubscribe", true);
    } catch (error) {
      console.warn("保存首次订阅标记失败", error);
    }
  });

  // 用户取消订阅
  const cancelSubscribe = () => changeSubscription("取消订阅失败，请稍后重试", async accountSession => {
    await MessageUnSubscription(templIds);
    if (session !== accountSession) return;
    oneTimeGrant.value = false;
    serverSubscribed.Status = "reject";
    serverSubscribed.MessageSent = true;
    prompt.showToast("success", "取消订阅成功");
    void getSeverSubscribe();
  });

  // 自动续订
  const autoRenew = () => {
    const permission = settings.value?.subscriptionsSetting;
    if (!permission?.mainSwitch || permission.itemSettings?.[templIds[0]] !== 'accept') return;
    if (serverSubscribed.Status !== "accept" || !serverSubscribed.MessageSent) return;

    return changeSubscription("自动订阅失败，请稍后重试", async accountSession => {
      const accepted = await requestSubscription(accountSession);
      if (session === accountSession) autoSubscribeNotify.visible = accepted;
    });
  }

  return {
    loginSubscribeDialogVisible,
    subscribeDialogVisible,
    autoSubscribeNotify,
    resetForAccount,
    isSubscribe,
    serverSubscribed,
    subscribeMessage,
    cancelSubscribe,
    getSetting,
    autoRenew,
    getSeverSubscribe
  };
});